"""P5 Part 1 STEP 0c/0d — no fake issue may reach the report, and the order is right."""

from __future__ import annotations

import json

from unittest.mock import patch

from worker.orchestrator import AnalysisOrchestrator, JobContext
from preprocessor.qc_checks import QCIssue


def _ctx() -> JobContext:
    return JobContext(
        job_id="job-1",
        video_id="video-1",
        video_path="video.mp4",
        target_platforms=["tiktok"],
    )


def _artifacts(**extra) -> dict:
    artifacts = {
        "warnings": [],
        "preprocessor": {"keyframes": [], "duration_sec": 10.0},
        "audio": {"transcript": "hello", "segments": []},
        "classification": {"content_type": "product"},
        "events": {"findings": []},
        "issues": {"items": []},
        "qc_ai_findings": "off",
    }
    artifacts.update(extra)
    return artifacts


def _qc_issue() -> dict:
    return {
        "source": "qc_check",
        "check_id": "black_frames",
        "title": "Black frames",
        "severity": "MUST_FIX",
        "category": "visual",
        "description": "Black frames run from 20.0 s to 21.5 s (1.5 s), over the 1.0 s limit.",
        "timestamp_start": 20.0,
        "timestamp_end": 21.5,
        "evidence": {"status": "measured", "values": {"seconds": 1.5, "min_seconds": 1.0}},
    }


def _qc_object(**overrides) -> QCIssue:
    """The same issue as a real QCIssue (what run_qc_checks returns)."""
    fields = dict(_qc_issue())
    fields.update(overrides)
    return QCIssue(**fields)


def _judge(artifacts: dict) -> dict:
    orchestrator = AnalysisOrchestrator()
    with patch("worker.orchestrator.extract_frame_at", side_effect=RuntimeError("no frame")):
        return orchestrator._run_qc_judge(_ctx(), artifacts)


def test_a_gemini_agent_finding_never_becomes_an_issue():
    artifacts = _artifacts(events={"findings": [{
        "title": "Text cut off at the top",
        "severity": "MUST_FIX",
        "category": "visual",
        "description": "raw Gemini text",
    }]})

    report = _judge(artifacts)

    assert report["items"] == []
    assert report["must_fix_count"] == 0
    assert report["verdict"] == "READY"


def test_an_intelligence_or_prediction_finding_never_becomes_an_issue():
    artifacts = _artifacts(
        intelligence={"findings": [{"title": "Weak hook", "severity": "MUST_FIX"}]},
        prediction={"findings": [{"title": "Low reach", "severity": "MUST_FIX"}]},
    )

    report = _judge(artifacts)

    assert report["items"] == []


def test_a_measured_qc_issue_is_kept_and_counted():
    artifacts = _artifacts(preprocessor={"keyframes": [], "duration_sec": 30.0},
                           issues={"items": [_qc_issue()]})

    report = _judge(artifacts)

    assert [item["check_id"] for item in report["items"]] == ["black_frames"]
    assert report["must_fix_count"] == 1
    assert report["check_count"] == 1
    assert report["verdict"] == "NEEDS_FIXES"
    assert report["prediction_status"] == "LOCKED_MUST_FIX"
    # The measurement survives the frame-attachment step (no frame was found here).
    assert report["items"][0]["evidence"]["status"] == "measured"


def test_the_report_counts_only_gate_approved_issues():
    artifacts = _artifacts(
        findings={"items": [_qc_issue(), {"title": "AI finding", "severity": "MUST_FIX"}],
                  "verdict": "NEEDS_FIXES"},
        prediction_status="LOCKED_MUST_FIX",
    )

    report = AnalysisOrchestrator()._run_final_report(_ctx(), artifacts)

    assert report["must_fix_count"] == 1
    assert report["findings_count"] == 1
    assert report["qc_ai_findings"] == "off"



def test_the_judge_cannot_add_or_rewrite_an_issue():
    """P5 ISSUES fix: the report's issues are the approved dicts, untouched.

    The judge returns the verdict and the counts only; nothing it says about an
    issue (title, description, severity, evidence) or any extra finding is used.
    """
    invented = {
        "verdict": "NEEDS_FIXES", "must_fix_count": 1, "check_count": 1,
        "findings": [{"title": "Judge invented this", "severity": "MUST_FIX"}],
    }
    artifacts = _artifacts(preprocessor={"keyframes": [], "duration_sec": 30.0},
                           issues={"items": [_qc_issue()]})
    with patch("worker.orchestrator.evaluate_qc_report", return_value=invented):
        report = _judge(artifacts)

    assert [item["check_id"] for item in report["items"]] == ["black_frames"]
    assert report["items"] == [_qc_issue()]
    assert not any(
        warning.get("warning_type") == "judge_issue_dropped" for warning in artifacts["warnings"]
    )


def test_run_qc_checks_is_the_only_producer_of_candidates():
    """The orchestrator stage is a thin wrapper: checks -> gate -> items."""
    orchestrator = AnalysisOrchestrator()
    artifacts = _artifacts()

    with patch("worker.orchestrator.run_qc_checks", return_value={
        "candidates": [_qc_object(), {"title": "AI finding", "severity": "MUST_FIX"}],
        "warnings": [],
        "checks": {"black_frames": "measured"},
        "seconds": 0.4,
    }):
        stage = orchestrator._run_qc_checks(_ctx(), artifacts)

    assert [item["check_id"] for item in stage["items"]] == ["black_frames"]
    assert stage["candidate_count"] == 2
    assert stage["dropped_count"] == 1
    # The gate serialized the QCIssue: what is stored is a plain dict.
    assert isinstance(stage["items"][0], dict)
    assert not isinstance(stage["items"][0], QCIssue)



def test_an_accepted_issue_survives_json_round_trip_in_the_report_pdf_and_history():
    """(c) The saved issue is a plain dict and must keep working everywhere.

    Report: ``_run_final_report``. PDF: ``build_pdf_sections``. History: the same
    gate counts the worker writes to the reports row. Nothing asks for a QCIssue.
    """
    from export.export_pdf import build_pdf_sections
    from preprocessor.issue_gate import approved_issues, count_by_severity

    artifacts = _artifacts(preprocessor={"keyframes": [], "duration_sec": 30.0},
                           issues={"items": [_qc_issue()]})
    report = _judge(artifacts)
    artifacts["findings"] = report
    reloaded = json.loads(json.dumps(artifacts))

    # The report builder reads the saved dicts.
    final = AnalysisOrchestrator()._run_final_report(_ctx(), reloaded)
    assert final["verdict"] == "NEEDS_FIXES"
    assert final["must_fix_count"] == 1
    assert final["findings_count"] == 1

    # The PDF is built from the same dicts.
    sections = build_pdf_sections({"artifacts": reloaded, "status": "completed"})
    issue_section = next(section for section in sections if section["kind"] == "section")
    assert issue_section["heading"] == "Issues found (1)"
    assert issue_section["lines"][0].startswith("[FIX]")
    assert "Black frames" in issue_section["lines"][0]

    # The history row (worker/runner.py) counts them through the gate.
    approved = approved_issues(reloaded)
    assert [item["check_id"] for item in approved] == ["black_frames"]
    assert count_by_severity(approved)["MUST_FIX"] == 1
    assert approved[0]["evidence"]["status"] == "measured"


def test_the_checks_run_before_the_judge_and_the_quality_thread_is_joined_once():
    from worker.stage_runner import StageResult

    orchestrator = AnalysisOrchestrator()
    order: list[str] = []
    joins = {"count": 0}

    class _QualityTask:
        result = {"metrics": [], "resolution": {}, "seconds": 0.1}
        error = None
        seconds = 0.1

        def join(self, timeout=None):
            joins["count"] += 1
            return self

    class _MotionTask:
        camera_intervals: list = []
        focus_intervals: list = []
        error = None
        seconds = 0.1
        cpu_seconds = 0.1

        def join(self):
            return self

    outputs = {
        "preprocessing": {"keyframes": [], "duration_sec": 10.0},
        "speech_music": {"transcript": "", "segments": [], "warnings": []},
        "classification": {"content_type": "product"},
        "vision_events": {"findings": [], "events": [], "video_events": []},
        "qc_checks": {"items": [], "check_count": 0, "checks": {}, "seconds": 0.0},
        "qc_judge": {"items": [], "must_fix_count": 0, "verdict": "READY"},
        "intelligence": {},
        "prediction": None,
        "reporting": {"job_id": "job-1"},
    }

    def fake_run(name, func, *args):
        order.append(name)
        return StageResult(
            stage_name=name, success=True, output=outputs.get(name), duration_sec=0.01)

    with patch("worker.orchestrator.StageRunner.run_stage", side_effect=fake_run), \
         patch("worker.orchestrator.upload_video", return_value=object()), \
         patch("worker.orchestrator.MotionAnalysisTask") as motion_cls, \
         patch("worker.orchestrator.QualityAnalysisTask") as quality_cls:
        motion_cls.return_value.start.return_value = _MotionTask()
        quality_cls.return_value.start.return_value = _QualityTask()
        result = orchestrator._process_job_inner(_ctx())

    assert order.index("qc_checks") < order.index("qc_judge")
    assert joins["count"] == 1, "the quality thread must be joined exactly once"
    assert "quality" in result["artifacts"]["audit"]["stages"]
    assert result["artifacts"]["issues"] == outputs["qc_checks"]
    assert result["artifacts"]["quality"] == _QualityTask.result
