"""P5 Part 1 STEP 1 — QC_AI_FINDINGS (default "off") turns the old AI finders off."""

from __future__ import annotations

from unittest.mock import patch

from config.qc_switch import ai_findings_enabled, ai_findings_state
from worker.orchestrator import AnalysisOrchestrator, JobContext


def _ctx() -> JobContext:
    return JobContext(
        job_id="job-1",
        video_id="video-1",
        video_path="video.mp4",
        target_platforms=["tiktok"],
    )


def _artifacts() -> dict:
    return {
        "warnings": [],
        "preprocessor": {"keyframes": [{"timestamp_sec": 0.0, "path": "kf.jpg"}],
                         "duration_sec": 10.0},
        "audio": {"transcript": "hello", "segments": []},
        "classification": {"content_type": "product"},
        "issues": {"items": []},
    }


def _boom(*_args, **_kwargs):
    raise AssertionError("this agent must not be called when the AI finders are off")


# --------------------------------------------------------------------------- #
# the switch itself
# --------------------------------------------------------------------------- #
def test_the_default_is_off(monkeypatch):
    monkeypatch.delenv("QC_AI_FINDINGS", raising=False)

    assert ai_findings_state() == "off"
    assert ai_findings_enabled() is False


def test_only_an_explicit_on_value_turns_it_on(monkeypatch):
    for value in ("on", "ON", "true", "1", "yes"):
        monkeypatch.setenv("QC_AI_FINDINGS", value)
        assert ai_findings_enabled() is True, value

    for value in ("off", "", "0", "no", "maybe"):
        monkeypatch.setenv("QC_AI_FINDINGS", value)
        assert ai_findings_enabled() is False, value


# --------------------------------------------------------------------------- #
# the agents are not called with the switch off
# --------------------------------------------------------------------------- #
def test_the_visual_agent_is_not_called_when_off(monkeypatch):
    monkeypatch.delenv("QC_AI_FINDINGS", raising=False)
    artifacts = _artifacts()

    with patch("worker.orchestrator.video_part", return_value="VIDEO"), \
         patch("worker.orchestrator.extract_video_events",
               return_value={"events": [], "warnings": []}), \
         patch("agents.visual.review_visual", side_effect=_boom):
        stage = AnalysisOrchestrator()._run_multimodal_vision(_ctx(), artifacts)

    assert stage["findings"] == []
    assert not any(w.get("warning_type") == "agent_failure" for w in artifacts["warnings"])


def test_the_audio_and_brand_agents_are_not_called_when_off(monkeypatch):
    monkeypatch.delenv("QC_AI_FINDINGS", raising=False)
    artifacts = _artifacts()

    with patch("worker.orchestrator.review_audio", side_effect=_boom), \
         patch("worker.orchestrator.review_brand", side_effect=_boom), \
         patch("worker.orchestrator.load_rules", return_value={"products": []}), \
         patch("worker.orchestrator.extract_frame_at", side_effect=RuntimeError("no frame")):
        report = AnalysisOrchestrator()._run_qc_judge(_ctx(), artifacts)

    assert report["items"] == []
    assert report["verdict"] == "READY"
    assert not any(w.get("warning_type") == "agent_failure" for w in artifacts["warnings"])


def test_the_agents_are_called_when_the_switch_is_on(monkeypatch):
    monkeypatch.setenv("QC_AI_FINDINGS", "on")
    artifacts = _artifacts()
    finding = {"title": "Wrong product", "severity": "must_fix", "description": "competitor"}

    with patch("worker.orchestrator.review_audio", return_value={"findings": []}), \
         patch("worker.orchestrator.review_brand", return_value={"findings": [finding]}) as brand, \
         patch("worker.orchestrator.load_rules", return_value={"products": []}), \
         patch("worker.orchestrator.extract_frame_at", side_effect=RuntimeError("no frame")):
        report = AnalysisOrchestrator()._run_qc_judge(_ctx(), artifacts)

    assert brand.called
    # Even with the finders on, an agent finding is not a measured check: no issue.
    assert report["items"] == []


# --------------------------------------------------------------------------- #
# the switch is recorded in the report
# --------------------------------------------------------------------------- #
def test_the_report_records_the_switch_state(monkeypatch):
    monkeypatch.delenv("QC_AI_FINDINGS", raising=False)
    artifacts = _artifacts()
    artifacts["qc_ai_findings"] = ai_findings_state()

    report = AnalysisOrchestrator()._run_final_report(_ctx(), artifacts)

    assert report["qc_ai_findings"] == "off"
