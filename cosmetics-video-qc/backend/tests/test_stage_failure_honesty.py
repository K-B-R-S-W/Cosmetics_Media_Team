"""RUN 11 / F-02: a stage that could not run must never read as a clean report.

The run-10 audit found the orchestrator substituting an empty result when
``qc_checks``/``intelligence`` failed, and never checking ``reporting``. These tests
pin the three claims:

* a failed ``qc_checks`` stage adds a ``*_failure`` warning and degrades the job;
* a failed ``intelligence`` stage does the same;
* a failed ``reporting`` stage fails the job instead of continuing with no report.

They also assert the value the operator sees (the PDF result label) is not a clean
"Passed".
"""

from __future__ import annotations

from unittest.mock import patch

from export.export_pdf import build_pdf_sections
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


_GOOD_OUTPUTS = {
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


def _run_with(failing: str, *, error: str = "boom"):
    """Run the real pipeline with exactly one stage forced to fail."""
    orchestrator = AnalysisOrchestrator()

    def fake_run(name, func, *args):
        if name == failing:
            return StageResult(
                stage_name=name, success=False, duration_sec=0.01, error_message=error,
            )
        return StageResult(
            stage_name=name,
            success=True,
            output=_GOOD_OUTPUTS.get(name),
            duration_sec=0.01,
        )

    with patch("worker.orchestrator.StageRunner.run_stage", side_effect=fake_run), \
         patch("worker.orchestrator.upload_video", return_value=object()), \
         patch("worker.orchestrator.MotionAnalysisTask") as motion_cls, \
         patch("worker.orchestrator.QualityAnalysisTask") as quality_cls:
        motion_cls.return_value.start.return_value = _MotionTask()
        quality_cls.return_value.start.return_value = _QualityTask()
        return orchestrator._process_job_inner(_ctx())


def _warning_types(artifacts: dict) -> list[str]:
    return [str(row.get("warning_type") or "") for row in artifacts.get("warnings", [])]


def _full_report(result: dict) -> dict:
    """The shape the worker saves as ``reports.full_report_json``.

    build_pdf_sections() reads ``report["artifacts"]["audit"]`` and
    ``report["artifacts"]["warnings"]``, which only exist on this outer object.
    """
    return {"status": result["status"], "artifacts": result["artifacts"]}


# --------------------------------------------------------------------------- #
# F-02: qc_checks
# --------------------------------------------------------------------------- #
def test_a_failed_qc_checks_stage_adds_a_degrading_warning():
    result = _run_with("qc_checks")
    artifacts = result["artifacts"]

    assert "qc_checks_failure" in _warning_types(artifacts), (
        "a failed qc_checks stage must record a *_failure warning; "
        f"warnings were {_warning_types(artifacts)}"
    )
    row = next(
        warning for warning in artifacts["warnings"]
        if warning["warning_type"] == "qc_checks_failure"
    )
    assert row["stage"] == "qc_checks"


def test_a_failed_qc_checks_stage_degrades_the_job():
    result = _run_with("qc_checks")
    artifacts = result["artifacts"]

    assert result["status"] == "degraded", (
        "a failed qc_checks stage must degrade the job, not report 'completed'"
    )
    assert artifacts["job_status"] == "degraded"
    assert "qc_checks" in artifacts["failed_stages"]


def test_a_failed_qc_checks_stage_is_never_a_clean_passed_report():
    """The value the operator sees must not say the video passed."""
    result = _run_with("qc_checks")
    sections = build_pdf_sections(_full_report(result), status=result["status"])
    label = next(section for section in sections if section["kind"] == "result")["label"]

    assert label != "Passed", "a report whose deterministic checks never ran cannot pass"


# --------------------------------------------------------------------------- #
# F-02: intelligence
# --------------------------------------------------------------------------- #
def test_a_failed_intelligence_stage_adds_a_degrading_warning():
    result = _run_with("intelligence")
    artifacts = result["artifacts"]

    assert "intelligence_failure" in _warning_types(artifacts), (
        "a failed intelligence stage must record a *_failure warning; "
        f"warnings were {_warning_types(artifacts)}"
    )


def test_a_failed_intelligence_stage_degrades_the_job():
    result = _run_with("intelligence")
    assert result["status"] == "degraded"
    assert "intelligence" in result["artifacts"]["failed_stages"]


def test_a_failed_intelligence_stage_keeps_findings_verdict_and_records_warning():
    result = _run_with("intelligence")
    sections = build_pdf_sections(_full_report(result), status=result["status"])
    label = next(section for section in sections if section["kind"] == "result")["label"]
    assert label == "Passed"
    assert not any(section["kind"] == "degraded" for section in sections)
    assert "intelligence_failure" in _warning_types(result["artifacts"])


# --------------------------------------------------------------------------- #
# F-02: reporting fails the job
# --------------------------------------------------------------------------- #
def test_a_failed_reporting_stage_fails_the_job():
    result = _run_with("reporting", error="report builder exploded")

    assert result["status"] == "failed", (
        "reporting is the stage that produces the saved report; it must fail the job"
    )
    assert result["stage"] == "reporting"
    assert "report builder exploded" in str(result.get("error"))
