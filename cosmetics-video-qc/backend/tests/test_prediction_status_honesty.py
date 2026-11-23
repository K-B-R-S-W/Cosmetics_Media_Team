"""RUN 11 / F-08: a failed prediction stage is never recorded as UNLOCKED.

The orchestrator used to set ``prediction_status = "UNLOCKED"`` right after
``job_artifacts["prediction"] = None`` when the prediction stage raised, so the
Analyzer showed an available forecast card with nothing behind it.
"""

from __future__ import annotations

from unittest.mock import patch

from worker.orchestrator import AnalysisOrchestrator, JobContext
from worker.stage_runner import StageResult


def _ctx() -> JobContext:
    return JobContext(
        job_id="job-1",
        video_id="video-1",
        video_path="video.mp4",
        target_platforms=["tiktok"],
    )


class _QualityTask:
    result = {"metrics": [], "resolution": {}, "seconds": 0.1}
    error = None
    seconds = 0.1

    def join(self, timeout=None):
        return self


class _MotionTask:
    camera_intervals: list = []
    focus_intervals: list = []
    error = None
    seconds = 0.1
    cpu_seconds = 0.1

    def join(self):
        return self


_OUTPUTS = {
    "preprocessing": {"keyframes": [], "duration_sec": 10.0},
    "speech_music": {"transcript": "", "segments": [], "warnings": []},
    "classification": {"content_type": "product"},
    "vision_events": {"findings": [], "events": [], "video_events": []},
    "qc_checks": {"items": [], "check_count": 0, "candidate_count": 0,
                  "dropped_count": 0, "checks": {}, "seconds": 0.0},
    "qc_judge": {"items": [], "must_fix_count": 0, "check_count": 0, "verdict": "READY"},
    "intelligence": {},
    "prediction": None,
    "reporting": {"job_id": "job-1", "verdict": "READY", "status": "completed"},
}


def _run_with(failing: str):
    orchestrator = AnalysisOrchestrator()

    def fake_run(name, func, *args):
        if name == failing:
            return StageResult(
                stage_name=name, success=False, duration_sec=0.01, error_message="boom",
            )
        return StageResult(
            stage_name=name, success=True, output=_OUTPUTS.get(name), duration_sec=0.01,
        )

    with patch("worker.orchestrator.StageRunner.run_stage", side_effect=fake_run), \
         patch("worker.orchestrator.upload_video", return_value=object()), \
         patch("worker.orchestrator.MotionAnalysisTask") as motion_cls, \
         patch("worker.orchestrator.QualityAnalysisTask") as quality_cls:
        motion_cls.return_value.start.return_value = _MotionTask()
        quality_cls.return_value.start.return_value = _QualityTask()
        return orchestrator._process_job_inner(_ctx())


def test_a_failed_prediction_stage_is_not_recorded_as_unlocked():
    result = _run_with("prediction")
    artifacts = result["artifacts"]

    assert artifacts["prediction"] is None
    assert artifacts["prediction_status"] != "UNLOCKED", (
        "prediction raised, so it cannot be reported as unlocked"
    )
    assert artifacts["prediction_status"] == "UNAVAILABLE"


def test_a_failed_prediction_is_carried_into_the_saved_report():
    """The report builder must carry UNAVAILABLE, not fall back to UNLOCKED."""
    result = _run_with("prediction")
    artifacts = dict(result["artifacts"])
    # Build the report with the real builder instead of the stub the harness
    # returns, so this asserts what the worker actually stores.
    artifacts.pop("report", None)
    built = AnalysisOrchestrator()._run_final_report(_ctx(), artifacts)

    assert built["prediction_status"] == "UNAVAILABLE"
    assert built["prediction"] is None


def test_an_unlocked_prediction_still_reports_unlocked():
    """Control: the fix must not change the happy path."""
    result = _run_with("none-of-them")
    artifacts = result["artifacts"]

    assert artifacts["prediction_status"] == "UNLOCKED"
    assert "prediction" not in artifacts["failed_stages"]
