"""P3.3 B2 (A8): the per-stage audit trail saved with the report.

Every Gemini call here is mocked; no network, database or media is used.
"""

from __future__ import annotations

import hashlib
from unittest.mock import patch

from worker.cost_router import CostRouter
from worker.orchestrator import AnalysisOrchestrator, JobContext, _StageAudit, _git_short_hash
from worker.stage_runner import StageResult


def _sha8(prompt: str) -> str:
    return hashlib.sha256(prompt.encode("utf-8")).hexdigest()[:8]


def test_stage_audit_records_model_prompt_version_seconds_and_status():
    audit = _StageAudit()
    audit.start("classification")
    audit.note_model("gemini-3.1-pro-preview")
    audit.note_prompt("Classify this video")
    audit.finish("classification", 12.3456, True)

    result = audit.to_dict(
        warnings=[],
        started_at="2026-11-02T10:00:00+00:00",
        finished_at="2026-11-02T10:05:00+00:00",
    )

    assert result["started_at"] == "2026-11-02T10:00:00+00:00"
    assert result["finished_at"] == "2026-11-02T10:05:00+00:00"
    assert result["git"] == _git_short_hash()
    assert result["stages"]["classification"] == {
        "model": "gemini-3.1-pro-preview",
        "prompt_version": _sha8("Classify this video"),
        "seconds": 12.346,
        "status": "ok",
    }


def test_the_prompt_version_is_the_first_8_hex_chars_of_the_sha256():
    version = _StageAudit.to_dict(
        _audit_with_prompt("Send this exact prompt"), warnings=[], started_at="a", finished_at="b"
    )["stages"]["vision_events"]["prompt_version"]

    assert version == _sha8("Send this exact prompt")
    assert len(version) == 8
    assert all(char in "0123456789abcdef" for char in version)


def _audit_with_prompt(prompt: str) -> _StageAudit:
    audit = _StageAudit()
    audit.start("vision_events")
    audit.note_model("gemini-4-argon")
    audit.note_prompt(prompt)
    audit.finish("vision_events", 1.0, True)
    return audit


def test_a_degrading_warning_marks_that_stage_degraded():
    audit = _audit_with_prompt("prompt")
    audit.start("qc_judge")
    audit.finish("qc_judge", 2.0, True)

    stages = audit.to_dict(
        warnings=[{
            "agent": "audio",
            "stage": "qc_judge",
            "warning_type": "agent_failure",
            "message": "Audio QC review skipped or failed.",
        }],
        started_at="a",
        finished_at="b",
    )["stages"]

    assert stages["qc_judge"]["status"] == "degraded"
    assert stages["vision_events"]["status"] == "ok"


def test_a_failed_stage_is_marked_failed():
    audit = _StageAudit()
    audit.start("preprocessing")
    audit.finish("preprocessing", 3.0, False)

    stages = audit.to_dict(warnings=[], started_at="a", finished_at="b")["stages"]

    assert stages["preprocessing"]["status"] == "failed"
    assert stages["preprocessing"]["model"] is None
    assert stages["preprocessing"]["prompt_version"] is None


def test_the_model_per_stage_comes_from_the_existing_usage_ledger():
    audit = _StageAudit()
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    audit.start("vision_events")

    orchestrator._usage_recorder("job-1", audit)("gemini-4-argon", 1200, 300)

    audit.finish("vision_events", 30.0, True)
    row = audit.to_dict(warnings=[], started_at="a", finished_at="b")["stages"]["vision_events"]

    assert row["model"] == "gemini-4-argon"
    # The ledger is still the only ledger: one record, same model.
    assert [record.model for record in orchestrator.cost_router.records] == ["gemini-4-argon"]


class _FakeMotionTask:
    def __init__(self):
        self.camera_intervals = []
        self.focus_intervals = []
        self.error = None
        self.seconds = 0.1
        self.cpu_seconds = 0.1

    def join(self):
        return self


def _ctx() -> JobContext:
    return JobContext(
        job_id="job-1",
        video_id="video-1",
        video_path="video.mp4",
        target_platforms=["tiktok"],
    )


def _stage_output(name: str):
    return {
        "preprocessing": {"keyframes": [], "duration_sec": 10.0},
        "speech_music": {"transcript": "", "segments": [], "warnings": []},
        "classification": {"content_type": "product"},
        "vision_events": {"findings": [], "events": [], "video_events": []},
        "qc_judge": {"items": [], "must_fix_count": 0, "verdict": "READY"},
        "intelligence": {},
        "prediction": None,
        "reporting": {"job_id": "job-1"},
    }.get(name)


def test_the_audit_trail_is_saved_with_the_report():
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))

    def fake_run(name, func, *args):
        return StageResult(stage_name=name, success=True, output=_stage_output(name), duration_sec=1.5)

    with patch("worker.orchestrator.StageRunner.run_stage", side_effect=fake_run), \
         patch("worker.orchestrator.upload_video", return_value=object()), \
         patch("worker.orchestrator.MotionAnalysisTask") as task_cls:
        task_cls.return_value.start.return_value = _FakeMotionTask()
        result = orchestrator._process_job_inner(_ctx())

    artifacts = result["artifacts"]
    audit = artifacts["audit"]

    assert set(audit) == {"started_at", "finished_at", "git", "stages"}
    assert audit["started_at"] and audit["finished_at"]
    assert set(audit["stages"]) >= {
        "preprocessing", "classification", "vision_events", "qc_judge", "reporting",
    }
    assert audit["stages"]["qc_judge"]["seconds"] == 1.5
    assert audit["stages"]["qc_judge"]["status"] == "ok"
    # The same object is exposed in the report JSON the API and the page read.
    assert artifacts["report"]["audit"] is audit
