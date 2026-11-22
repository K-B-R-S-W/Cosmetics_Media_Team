"""AI suggestions are kept apart from measured findings.

Every model call is mocked; nothing here reaches the network, the database or a
paid provider.
"""

from __future__ import annotations

from unittest.mock import patch

from agents.ai_suggestions import AI_SUGGESTION_LABEL, build_ai_suggestions
from export import export_pdf
from worker.cost_router import CostRouter
from worker.orchestrator import AnalysisOrchestrator, JobContext


def _ctx() -> JobContext:
    return JobContext(
        job_id="job-ai-suggestions",
        video_id="video-ai-suggestions",
        video_path="video.mp4",
        target_platforms=["tiktok"],
    )


def _artifacts(state: str) -> dict:
    return {
        "warnings": [],
        "qc_ai_findings": state,
        "issues": {"items": [], "checks": {}},
        "events": {"findings": []},
        "audio": {"transcript": "hello", "segments": [], "loudness": {}},
        "classification": {"content_type": "product"},
        "preprocessor": {"duration_sec": 10.0, "keyframes": []},
    }


def _finding(title: str = "Lighting is uneven") -> dict:
    return {
        "title": title,
        "description": "The presenter is half in shadow from 2s to 4s.",
        "evidence": "The left side of the face is dark at 2.0s.",
        "severity": "recommended",
        "timestamp_start_sec": 2.0,
        "timestamp_end_sec": 4.0,
    }


def test_a_suggestion_without_a_timestamp_or_evidence_is_dropped():
    findings = [
        {"title": "no timestamp", "description": "seen somewhere"},
        {"title": "no evidence", "description": "", "timestamp_start_sec": 1.0},
        {"title": "valid", "description": "the logo is missing at 3s", "timestamp_start_sec": 3.0},
    ]

    suggestions = build_ai_suggestions(findings, agent="visual", model="mock-model")

    assert [row["title"] for row in suggestions] == ["valid"]
    assert suggestions[0]["measured"] is False
    assert suggestions[0]["label"] == AI_SUGGESTION_LABEL
    assert suggestions[0]["evidence"] == "the logo is missing at 3s"
    assert suggestions[0]["timestamp_start_sec"] == 3.0


def test_suggestions_never_change_the_counts_or_verdict():
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    ctx = _ctx()

    off_artifacts = _artifacts("off")
    with patch("worker.orchestrator.review_audio", side_effect=AssertionError("must not run")), \
         patch("worker.orchestrator.review_brand", side_effect=AssertionError("must not run")), \
         patch("worker.orchestrator.load_rules", return_value={}):
        off_report = orchestrator._run_qc_judge(ctx, off_artifacts)
    assert "ai_suggestions" not in off_artifacts

    on_artifacts = _artifacts("on")
    with patch("worker.orchestrator.review_audio", return_value={"findings": [_finding("Audio note")]}), \
         patch("worker.orchestrator.review_brand", return_value={"findings": [_finding("Brand note")]}), \
         patch("worker.orchestrator.load_rules", return_value={}):
        on_report = orchestrator._run_qc_judge(ctx, on_artifacts)

    assert on_report["verdict"] == off_report["verdict"]
    assert on_report["check_count"] == off_report["check_count"]
    assert on_report["must_fix_count"] == off_report["must_fix_count"]
    assert on_report["items"] == off_report["items"]

    suggestions = on_artifacts["ai_suggestions"]["items"]
    assert [row["title"] for row in suggestions] == ["Audio note", "Brand note"]
    assert all(row["measured"] is False for row in suggestions)


def test_the_ai_suggestions_have_their_own_pdf_section():
    report = {
        "status": "completed",
        "artifacts": {
            "findings": {"items": [{
                "source": "qc_check",
                "check_id": "spelling_catalog",
                "severity": "MUST_FIX",
                "title": "Brand name misspelled",
                "description": "Measured spelling mismatch.",
                "timestamp_start": 1.0,
                "evidence": {"status": "measured", "values": {"value": 1}},
            }]},
            "ai_suggestions": {
                "status": "ok",
                "note": None,
                "items": [{
                    "agent": "visual",
                    "title": "Possible shadow",
                    "evidence": "The face is dark at 2.0s.",
                    "timestamp_start_sec": 2.0,
                    "timestamp_end_sec": 4.0,
                }],
            },
        },
    }

    sections = export_pdf.build_pdf_sections(report, status="completed")

    result = next(section for section in sections if section["kind"] == "result")
    assert result["label"] == "Needs fixes"
    assert (result["fix"], result["check"]) == (1, 0)
    issues = next(section for section in sections if section["kind"] == "issues")
    assert len(issues["issues"]) == 1
    ai = next(section for section in sections if section["kind"] == "ai_suggestions")
    assert "NOT MEASURED" in ai["heading"]
    assert len(ai["items"]) == 1
    assert ai["items"][0]["evidence"] == "The face is dark at 2.0s."


def test_the_saved_report_carries_suggestions_separately():
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    ctx = _ctx()
    artifacts = _artifacts("on")
    with patch("worker.orchestrator.review_audio", return_value={"findings": [_finding("Audio note")]}), \
         patch("worker.orchestrator.review_brand", return_value={"findings": []}), \
         patch("worker.orchestrator.load_rules", return_value={}):
        orchestrator._run_qc_judge(ctx, artifacts)
    artifacts["findings"] = {"verdict": "READY", "items": []}

    report = orchestrator._run_final_report(ctx, artifacts)

    assert report["verdict"] == "READY"
    assert report["must_fix_count"] == 0
    assert report["check_count"] == 0
    assert report["ai_suggestions"]["items"][0]["title"] == "Audio note"
    assert report["ai_suggestions"]["items"][0]["measured"] is False
