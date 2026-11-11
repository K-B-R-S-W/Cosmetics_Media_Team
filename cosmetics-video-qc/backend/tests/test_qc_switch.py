"""V1 Part 2 — the AI-finders switch resolves settings -> env -> off and is pinned per job."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest

from config.qc_switch import (
    ai_findings_enabled,
    ai_findings_state,
    clear_qc_ai_findings_cache,
)
from worker.orchestrator import (
    AnalysisOrchestrator,
    JobContext,
    _ai_findings_enabled,
    _pin_ai_findings,
)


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


def _db_with(value):
    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.maybe_single.return_value.execute.return_value.data = (
        None if value is None else {"value": value}
    )
    return db


@pytest.fixture(autouse=True)
def _isolate_settings(monkeypatch):
    """No unit test reads the real settings table unless it supplies a mock."""
    clear_qc_ai_findings_cache()
    monkeypatch.delenv("QC_AI_FINDINGS", raising=False)
    with patch("db.client.get_db", side_effect=RuntimeError("no db in unit tests")):
        yield
    clear_qc_ai_findings_cache()


def _boom(*_args, **_kwargs):
    raise AssertionError("this agent must not be called when the AI finders are off")


# --------------------------------------------------------------------------- #
# resolution order: settings row -> env -> off
# --------------------------------------------------------------------------- #
def test_the_default_is_off():
    assert ai_findings_state() == "off"
    assert ai_findings_enabled() is False


def test_saved_off_beats_env_on(monkeypatch):
    monkeypatch.setenv("QC_AI_FINDINGS", "on")
    with patch("db.client.get_db", return_value=_db_with("off")):
        assert ai_findings_state(force=True) == "off"


def test_saved_on_beats_env_off(monkeypatch):
    monkeypatch.setenv("QC_AI_FINDINGS", "off")
    with patch("db.client.get_db", return_value=_db_with("on")):
        assert ai_findings_state(force=True) == "on"


def test_missing_row_falls_back_to_environment(monkeypatch):
    monkeypatch.setenv("QC_AI_FINDINGS", "on")
    with patch("db.client.get_db", return_value=_db_with(None)):
        assert ai_findings_state(force=True) == "on"


def test_invalid_saved_value_falls_back_to_environment(monkeypatch):
    monkeypatch.setenv("QC_AI_FINDINGS", "on")
    with patch("db.client.get_db", return_value=_db_with("banana")):
        assert ai_findings_state(force=True) == "on"


def test_settings_read_failure_falls_back_to_environment(monkeypatch, caplog):
    monkeypatch.setenv("QC_AI_FINDINGS", "on")
    with patch("db.client.get_db", side_effect=RuntimeError("db unavailable")):
        assert ai_findings_state(force=True) == "on"
    assert "db unavailable" not in caplog.text


def test_the_settings_read_is_cached_for_the_next_call(monkeypatch):
    with patch("db.client.get_db", return_value=_db_with("off")) as get_db:
        assert ai_findings_state(force=True) == "off"
        assert ai_findings_state() == "off"
    assert get_db.call_count == 1


# --------------------------------------------------------------------------- #
# pinning: one read per job, a mid-job flip cannot change it
# --------------------------------------------------------------------------- #
def test_pinning_resolves_once_and_ignores_a_later_flip(monkeypatch):
    monkeypatch.setenv("QC_AI_FINDINGS", "on")
    ctx = _ctx()
    artifacts = _artifacts()

    with patch("worker.orchestrator.ai_findings_state", return_value="off"):
        assert _pin_ai_findings(ctx, artifacts) == "off"
    assert ctx.qc_ai_findings == "off"
    assert _ai_findings_enabled(artifacts) is False

    # A toggle flip during the mocked job must not change the pinned value.
    with patch("worker.orchestrator.ai_findings_state", return_value="on"):
        assert _ai_findings_enabled(artifacts) is False


def test_an_explicit_pin_never_reads_settings_or_env():
    ctx = _ctx()
    ctx.qc_ai_findings = "off"
    artifacts = _artifacts()
    with patch("worker.orchestrator.ai_findings_state", side_effect=AssertionError("must not resolve")):
        assert _pin_ai_findings(ctx, artifacts) == "off"
    assert artifacts["qc_ai_findings"] == "off"


# --------------------------------------------------------------------------- #
# the agents are not called with the pinned switch off
# --------------------------------------------------------------------------- #
def test_the_visual_agent_is_not_called_when_off():
    artifacts = _artifacts()
    artifacts["qc_ai_findings"] = "off"

    with patch("worker.orchestrator.video_part", return_value="VIDEO"), \
         patch("worker.orchestrator.extract_video_events",
               return_value={"events": [], "warnings": []}), \
         patch("agents.visual.review_visual", side_effect=_boom):
        stage = AnalysisOrchestrator()._run_multimodal_vision(_ctx(), artifacts)

    assert stage["findings"] == []
    assert not any(w.get("warning_type") == "agent_failure" for w in artifacts["warnings"])


def test_the_audio_and_brand_agents_are_not_called_when_off():
    artifacts = _artifacts()
    artifacts["qc_ai_findings"] = "off"

    with patch("worker.orchestrator.review_audio", side_effect=_boom), \
         patch("worker.orchestrator.review_brand", side_effect=_boom), \
         patch("worker.orchestrator.load_rules", return_value={"products": []}), \
         patch("worker.orchestrator.extract_frame_at", side_effect=RuntimeError("no frame")):
        report = AnalysisOrchestrator()._run_qc_judge(_ctx(), artifacts)

    assert report["items"] == []
    assert report["verdict"] == "READY"
    assert not any(w.get("warning_type") == "agent_failure" for w in artifacts["warnings"])


def test_the_agents_are_called_when_the_pinned_switch_is_on():
    artifacts = _artifacts()
    artifacts["qc_ai_findings"] = "on"
    finding = {"title": "Wrong product", "severity": "must_fix", "description": "competitor"}

    with patch("worker.orchestrator.review_audio", return_value={"findings": []}), \
         patch("worker.orchestrator.review_brand", return_value={"findings": [finding]}) as brand, \
         patch("worker.orchestrator.load_rules", return_value={"products": []}), \
         patch("worker.orchestrator.extract_frame_at", side_effect=RuntimeError("no frame")):
        report = AnalysisOrchestrator()._run_qc_judge(_ctx(), artifacts)

    assert brand.called
    # Even with the finders on, an agent finding is not a measured check: no issue.
    assert report["items"] == []


def test_the_report_records_the_pinned_state():
    artifacts = _artifacts()
    artifacts["qc_ai_findings"] = "off"

    report = AnalysisOrchestrator()._run_final_report(_ctx(), artifacts)

    assert report["qc_ai_findings"] == "off"
