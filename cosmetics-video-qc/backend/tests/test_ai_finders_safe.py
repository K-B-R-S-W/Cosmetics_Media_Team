"""AI suggestions are kept apart from measured findings.

Every model call is mocked; nothing here reaches the network, the database or a
paid provider.
"""

from __future__ import annotations

import logging
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from agents.ai_suggestions import (
    AI_SUGGESTION_LABEL,
    MAX_SUGGESTIONS_PER_REVIEWER,
    MAX_SUGGESTIONS_PER_VIDEO,
    ai_finders_max_cost_usd,
    build_ai_suggestions,
    build_ai_suggestions_with_drops,
    dedupe_ai_suggestions,
)
from agents.base import QuotaExhausted, call_gemini, resolve_model
from export import export_pdf
from worker.cost_router import CostRouter, UsageRecord
from worker.orchestrator import (
    PIPELINE_TO_USAGE_STAGE,
    AnalysisOrchestrator,
    JobContext,
    _StageAudit,
    _is_degrading_warning,
)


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


def _finding(title: str = "Brighten uneven lighting") -> dict:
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
        {"title": "Brighten dark frame", "description": "seen somewhere"},
        {"title": "Brighten dark frame", "description": "", "timestamp_start_sec": 1.0},
        {"title": "Brighten presenter face", "description": "the face is dark at 3s", "timestamp_start_sec": 3.0},
    ]

    suggestions = build_ai_suggestions(findings, agent="visual", model="mock-model")

    assert [row["title"] for row in suggestions] == ["Brighten presenter face"]
    assert suggestions[0]["measured"] is False
    assert suggestions[0]["label"] == AI_SUGGESTION_LABEL
    assert suggestions[0]["evidence"] == "the face is dark at 3s"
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
    with patch("worker.orchestrator.review_audio", return_value={"findings": [_finding("Lower background music")]}), \
         patch("worker.orchestrator.review_brand", return_value={"findings": [_finding("Hold product packshot")]}), \
         patch("worker.orchestrator.load_rules", return_value={}):
        on_report = orchestrator._run_qc_judge(ctx, on_artifacts)

    assert on_report["verdict"] == off_report["verdict"]
    assert on_report["check_count"] == off_report["check_count"]
    assert on_report["must_fix_count"] == off_report["must_fix_count"]
    assert on_report["items"] == off_report["items"]

    suggestions = on_artifacts["ai_suggestions"]["items"]
    # dedupe_ai_suggestions() orders the kept copies visual, brand, audio.
    assert [row["title"] for row in suggestions] == ["Hold product packshot", "Lower background music"]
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
    assert ai["heading"] == "AI SUGGESTIONS (1)"
    assert "NOT MEASURED" not in ai["heading"]
    assert len(ai["items"]) == 1
    assert ai["items"][0]["evidence"] == "The face is dark at 2.0s."


def test_the_saved_report_carries_suggestions_separately():
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    ctx = _ctx()
    artifacts = _artifacts("on")
    with patch("worker.orchestrator.review_audio", return_value={"findings": [_finding("Lower background music")]}), \
         patch("worker.orchestrator.review_brand", return_value={"findings": []}), \
         patch("worker.orchestrator.load_rules", return_value={}):
        orchestrator._run_qc_judge(ctx, artifacts)
    artifacts["findings"] = {"verdict": "READY", "items": []}

    report = orchestrator._run_final_report(ctx, artifacts)

    assert report["verdict"] == "READY"
    assert report["must_fix_count"] == 0
    assert report["check_count"] == 0
    assert report["ai_suggestions"]["items"][0]["title"] == "Lower background music"
    assert report["ai_suggestions"]["items"][0]["measured"] is False


FORBIDDEN_CATEGORIES = [
    ("price", "Price mismatch", "The on-screen price is Rs. 3,990 at 2s."),
    ("cta", "Shop Now missing", "Shop Now is not shown anywhere."),
    (
        "product_covered_by_overlay",
        "Product covered",
        "The product bottle is covered by a text overlay from 3s.",
    ),
    ("best_solution_claim", "Best solution", "The video calls the serum the best solution."),
    ("transcript_event", "Transcript event", "The transcript says the offer ends today."),
    ("camera_move", "Camera move", "A camera pan happens at 4s."),
]


def test_mocked_model_output_trying_each_forbidden_category_is_dropped():
    for category, title, evidence in FORBIDDEN_CATEGORIES:
        finding = {
            "title": title,
            "description": evidence,
            "evidence": evidence,
            "severity": "must_fix",
            "timestamp_start_sec": 1.0,
            "timestamp_end_sec": 2.0,
        }
        suggestions = build_ai_suggestions([finding], agent="visual")
        assert suggestions == [], category


def test_the_orchestrator_drops_forbidden_suggestions_for_every_finder():
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    artifacts = _artifacts("on")
    mocked_output = [
        {
            "title": title,
            "description": evidence,
            "evidence": evidence,
            "timestamp_start_sec": 1.0,
            "timestamp_end_sec": 2.0,
        }
        for _category, title, evidence in FORBIDDEN_CATEGORIES
    ]
    for agent in ("visual", "brand", "audio"):
        orchestrator._record_ai_suggestions(artifacts, agent, mocked_output)
    assert artifacts["ai_suggestions"]["items"] == []


def test_an_allowed_suggestion_still_survives():
    finding = {
        "title": "Brighten presenter face",
        "description": "The left side of the face is dark from 2s to 4s.",
        "evidence": "The left side of the face is dark at 2.0s.",
        "timestamp_start_sec": 2.0,
        "timestamp_end_sec": 4.0,
    }
    assert len(build_ai_suggestions([finding], agent="visual")) == 1


def _valid_finding(index: int) -> dict:
    return {
        "title": f"Brighten shot {index}",
        "description": f"The face is dark at {index}.0s.",
        "evidence": f"The face is dark at {index}.0s.",
        "timestamp_start_sec": float(index),
        "timestamp_end_sec": float(index) + 1.0,
    }


def _filtered_finding(index: int) -> dict:
    return {
        "title": f"Camera pan {index}",
        "description": f"A camera pan happens at {index}.0s.",
        "evidence": f"A camera pan happens at {index}.0s.",
        "timestamp_start_sec": float(index),
    }


def test_at_most_five_valid_suggestions_are_kept_in_model_order():
    suggestions = build_ai_suggestions(
        [_valid_finding(index) for index in range(1, 9)], agent="visual",
    )

    assert len(suggestions) == MAX_SUGGESTIONS_PER_REVIEWER == 5
    assert [row["title"] for row in suggestions] == [f"Brighten shot {n}" for n in range(1, 6)]
    assert [row["id"] for row in suggestions] == [f"ai-visual-{n}" for n in range(1, 6)]


def test_ids_are_sequential_after_filtering_with_no_gaps():
    findings = [
        _filtered_finding(1),
        _valid_finding(2),
        _filtered_finding(3),
        _valid_finding(4),
        _filtered_finding(5),
        _filtered_finding(6),
        _valid_finding(7),
        _filtered_finding(8),
    ]

    suggestions = build_ai_suggestions(findings, agent="visual")

    assert [row["title"] for row in suggestions] == ["Brighten shot 2", "Brighten shot 4", "Brighten shot 7"]
    assert [row["id"] for row in suggestions] == ["ai-visual-1", "ai-visual-2", "ai-visual-3"]


def test_the_five_candidate_cap_applies_independently_per_reviewer():
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    artifacts = _artifacts("on")
    eight = [_valid_finding(index) for index in range(1, 9)]

    for agent in ("visual", "audio", "brand"):
        orchestrator._record_ai_suggestions(artifacts, agent, eight)

    items = artifacts["ai_suggestions"]["items"]
    by_agent = {
        agent: [row for row in items if row["agent"] == agent]
        for agent in ("visual", "audio", "brand")
    }
    for agent, rows in by_agent.items():
        assert len(rows) == 5, agent
        assert [row["id"] for row in rows] == [f"ai-{agent}-{n}" for n in range(1, 6)]


def _suggestion(title: str, start: float, end: float | None, agent: str = "visual") -> dict:
    return {
        "id": f"ai-{agent}-{start}",
        "source": "ai_finder",
        "agent": agent,
        "measured": False,
        "title": title,
        "evidence": "The reviewer saw this in the frame.",
        "timestamp_start_sec": start,
        "timestamp_end_sec": end,
    }


def test_the_two_real_titles_merge_into_one_suggestion_flagged_by_both():
    dropped: dict = {}
    kept = dedupe_ai_suggestions([
        _suggestion("Missing brand logo", 0.0, 51.0, "visual"),
        _suggestion("Missing Brand Logo", 0.0, 51.0, "brand"),
    ], dropped)

    assert len(kept) == 1
    assert kept[0]["agent"] == "visual"
    assert kept[0]["title"] == "Missing brand logo"
    assert kept[0]["also_flagged_by"] == ["brand"]
    assert dropped == {"brand": {"duplicate": 1}}


def test_the_same_title_in_non_overlapping_ranges_is_kept_twice():
    dropped: dict = {}
    kept = dedupe_ai_suggestions([
        _suggestion("Missing brand logo", 0.0, 5.0, "visual"),
        _suggestion("Missing brand logo", 10.0, 15.0, "brand"),
    ], dropped)

    assert len(kept) == 2
    assert dropped == {}


def test_different_titles_at_the_same_time_are_kept_twice():
    dropped: dict = {}
    kept = dedupe_ai_suggestions([
        _suggestion("Missing brand logo", 0.0, 51.0, "visual"),
        _suggestion("Shadow on the presenter", 0.0, 51.0, "brand"),
    ], dropped)

    assert len(kept) == 2
    assert dropped == {}


def test_a_near_identical_title_merges_only_when_the_ranges_overlap():
    overlapping: dict = {}
    merged = dedupe_ai_suggestions([
        _suggestion("Missing brand logo", 0.0, 20.0, "visual"),
        _suggestion("Brand logo is missing", 10.0, 30.0, "brand"),
    ], overlapping)
    assert len(merged) == 1
    assert overlapping == {"brand": {"duplicate": 1}}

    separate: dict = {}
    kept = dedupe_ai_suggestions([
        _suggestion("Missing brand logo", 0.0, 5.0, "visual"),
        _suggestion("Brand logo is missing", 10.0, 30.0, "brand"),
    ], separate)
    assert len(kept) == 2
    assert separate == {}


def test_a_missing_end_is_a_whole_video_range():
    dropped: dict = {}
    kept = dedupe_ai_suggestions([
        _suggestion("Missing brand logo", 0.0, None, "visual"),
        _suggestion("Missing Brand Logo", 30.0, 40.0, "brand"),
    ], dropped)

    assert len(kept) == 1
    assert dropped == {"brand": {"duplicate": 1}}


def test_dedupe_keeps_the_visual_copy_then_brand_then_audio():
    dropped: dict = {}
    kept = dedupe_ai_suggestions([
        _suggestion("Missing brand logo", 0.0, 51.0, "audio"),
        _suggestion("Missing brand logo", 0.0, 51.0, "brand"),
        _suggestion("Missing brand logo", 0.0, 51.0, "visual"),
    ], dropped)

    assert len(kept) == 1
    assert kept[0]["agent"] == "visual"
    assert kept[0]["also_flagged_by"] == ["brand", "audio"]
    assert dropped == {"audio": {"duplicate": 1}, "brand": {"duplicate": 1}}


def test_dedupe_is_idempotent():
    items = [
        _suggestion("Missing brand logo", 0.0, 51.0, "visual"),
        _suggestion("Missing Brand Logo", 0.0, 51.0, "brand"),
    ]
    first = dedupe_ai_suggestions(items, {})
    second = dedupe_ai_suggestions(first, {})

    assert second == first
    assert len(second) == 1


def test_finalize_dedupes_and_records_the_merged_reviewer():
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    artifacts = _artifacts("on")
    orchestrator._record_ai_suggestions(artifacts, "visual", [{
        "title": "Hold product packshot",
        "description": "The product disappears too quickly.",
        "evidence": "The product disappears too quickly at 0.0s.",
        "timestamp_start_sec": 0.0,
        "timestamp_end_sec": 51.0,
    }])
    orchestrator._record_ai_suggestions(artifacts, "brand", [{
        "title": "Hold Product Packshot",
        "description": "The product disappears too quickly.",
        "evidence": "The product disappears too quickly at 0.0s.",
        "timestamp_start_sec": 0.0,
        "timestamp_end_sec": 51.0,
    }])

    orchestrator._finalize_ai_suggestions(artifacts)

    items = artifacts["ai_suggestions"]["items"]
    assert len(items) == 1
    assert items[0]["agent"] == "visual"
    assert items[0]["also_flagged_by"] == ["brand"]
    assert artifacts["ai_suggestions"]["dropped"]["brand"]["duplicate"] == 1


def test_dedupe_never_changes_counts_verdict_or_the_lock():
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    off_artifacts = _artifacts("off")
    with patch("worker.orchestrator.review_audio", side_effect=AssertionError("must not run")), \
         patch("worker.orchestrator.review_brand", side_effect=AssertionError("must not run")), \
         patch("worker.orchestrator.load_rules", return_value={}):
        off_report = orchestrator._run_qc_judge(_ctx(), off_artifacts)

    on_artifacts = _artifacts("on")
    duplicate = {
        "title": "Hold product packshot",
        "description": "The product disappears too quickly.",
        "evidence": "The product disappears too quickly at 0.0s.",
        "timestamp_start_sec": 0.0,
        "timestamp_end_sec": 51.0,
    }
    with patch("worker.orchestrator.review_audio", return_value={"findings": []}), \
         patch("worker.orchestrator.review_brand", return_value={"findings": [duplicate]}), \
         patch("worker.orchestrator.load_rules", return_value={}):
        on_report = orchestrator._run_qc_judge(_ctx(), on_artifacts)

    assert (on_report["verdict"], on_report["must_fix_count"], on_report["check_count"]) == (
        off_report["verdict"], off_report["must_fix_count"], off_report["check_count"],
    )
    assert on_report["prediction_status"] == off_report["prediction_status"] == "UNLOCKED"
    assert "ai_suggestions" not in off_artifacts
    assert len(on_artifacts["ai_suggestions"]["items"]) == 1


def test_truncation_never_touches_counts_verdict_or_forecast_lock():
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    eight = [_valid_finding(index) for index in range(1, 9)]

    off_artifacts = _artifacts("off")
    with patch("worker.orchestrator.review_audio", side_effect=AssertionError("must not run")), \
         patch("worker.orchestrator.review_brand", side_effect=AssertionError("must not run")), \
         patch("worker.orchestrator.load_rules", return_value={}):
        off_report = orchestrator._run_qc_judge(_ctx(), off_artifacts)

    on_artifacts = _artifacts("on")
    with patch("worker.orchestrator.review_audio", return_value={"findings": eight}), \
         patch("worker.orchestrator.review_brand", return_value={"findings": eight}), \
         patch("worker.orchestrator.load_rules", return_value={}):
        on_report = orchestrator._run_qc_judge(_ctx(), on_artifacts)

    assert (on_report["verdict"], on_report["must_fix_count"], on_report["check_count"]) == (
        off_report["verdict"], off_report["must_fix_count"], off_report["check_count"],
    )
    assert on_report["prediction_status"] == off_report["prediction_status"] == "UNLOCKED"
    # The two reviewers returned the same suggestions: the report shows one
    # copy of each, flagged by both, and the measured results are unchanged.
    assert len(on_artifacts["ai_suggestions"]["items"]) == MAX_SUGGESTIONS_PER_VIDEO == 3
    assert all(row["agent"] == "brand" for row in on_artifacts["ai_suggestions"]["items"])
    assert all(row["also_flagged_by"] == ["audio"] for row in on_artifacts["ai_suggestions"]["items"])


def _drop_mix() -> list[dict]:
    filtered = [
        {"title": "No timestamp", "description": "seen somewhere", "evidence": "seen somewhere"},
        {"title": "No evidence", "description": "", "evidence": "", "timestamp_start_sec": 1.0},
        {"title": "Price", "description": "Rs. 3,990", "evidence": "Rs. 3,990 at 1s",
         "timestamp_start_sec": 1.0},
        {"title": "CTA", "description": "Shop Now missing", "evidence": "Shop Now missing",
         "timestamp_start_sec": 1.0},
        {"title": "Overlay", "description": "The product bottle is covered by a text overlay",
         "evidence": "The product bottle is covered by a text overlay", "timestamp_start_sec": 1.0},
        {"title": "Best solution", "description": "best solution", "evidence": "best solution",
         "timestamp_start_sec": 1.0},
        {"title": "Transcript", "description": "The transcription splits early",
         "evidence": "The transcription splits early", "timestamp_start_sec": 1.0},
        {"title": "Camera", "description": "A camera pan happens",
         "evidence": "A camera pan happens", "timestamp_start_sec": 1.0},
    ]
    return [_valid_finding(1), _valid_finding(2), *filtered, *(
        _valid_finding(index) for index in range(3, 9)
    )]


def test_drop_counts_name_every_reason():
    suggestions, dropped = build_ai_suggestions_with_drops(_drop_mix(), agent="visual")

    assert len(suggestions) == 5
    assert dropped == {
        "no_timestamp": 1,
        "no_evidence": 1,
        "price": 1,
        "cta": 1,
        "product_covered_by_overlay": 1,
        "best_solution_claim": 1,
        "transcript_event": 1,
        "camera_move": 1,
        "over_limit": 3,
    }


def test_the_orchestrator_logs_and_stores_per_reviewer_drop_totals(caplog):
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    artifacts = _artifacts("on")
    caplog.set_level(logging.INFO, logger="worker.orchestrator")

    orchestrator._record_ai_suggestions(artifacts, "visual", _drop_mix())
    orchestrator._record_ai_suggestions(
        artifacts, "audio", [_valid_finding(1), {
            "title": "Price", "description": "LKR 100", "evidence": "LKR 100",
            "timestamp_start_sec": 1.0,
        }],
    )

    assert artifacts["ai_suggestions"]["dropped"] == {
        "visual": {
            "no_timestamp": 1,
            "no_evidence": 1,
            "price": 1,
            "cta": 1,
            "product_covered_by_overlay": 1,
            "best_solution_claim": 1,
            "transcript_event": 1,
            "camera_move": 1,
            "over_limit": 3,
        },
        "audio": {"price": 1},
    }
    messages = [record.getMessage() for record in caplog.records]
    assert any(
        message.startswith("AI finder visual: kept 5, dropped")
        and "camera_move" in message and "no_evidence" in message
        for message in messages
    )
    assert any(message.startswith("AI finder audio: kept 1, dropped") for message in messages)


def test_the_dropped_audit_key_never_changes_measured_results():
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))

    off_artifacts = _artifacts("off")
    with patch("worker.orchestrator.review_audio", side_effect=AssertionError("must not run")), \
         patch("worker.orchestrator.review_brand", side_effect=AssertionError("must not run")), \
         patch("worker.orchestrator.load_rules", return_value={}):
        off_report = orchestrator._run_qc_judge(_ctx(), off_artifacts)
    off_artifacts["findings"] = off_report
    off_sections = export_pdf.build_pdf_sections(
        {"status": "completed", "artifacts": off_artifacts}, status="completed",
    )
    off_result = next(section for section in off_sections if section["kind"] == "result")

    on_artifacts = _artifacts("on")
    with patch("worker.orchestrator.review_audio", return_value={"findings": _drop_mix()}), \
         patch("worker.orchestrator.review_brand", return_value={"findings": _drop_mix()}), \
         patch("worker.orchestrator.load_rules", return_value={}):
        on_report = orchestrator._run_qc_judge(_ctx(), on_artifacts)
    on_artifacts["findings"] = on_report
    on_sections = export_pdf.build_pdf_sections(
        {"status": "completed", "artifacts": on_artifacts}, status="completed",
    )
    on_result = next(section for section in on_sections if section["kind"] == "result")

    assert (on_report["verdict"], on_report["must_fix_count"], on_report["check_count"],
            on_report["prediction_status"]) == (
        off_report["verdict"], off_report["must_fix_count"], off_report["check_count"],
        off_report["prediction_status"],
    )
    assert on_result["label"] == off_result["label"]
    assert "dropped" in on_artifacts["ai_suggestions"]


def test_the_dropped_key_leaves_the_parity_case_verdict_alone():
    case = _stored_case("suggestions_present")
    artifacts = case["report"]["full_report_json"]["artifacts"]
    baseline = export_pdf.build_pdf_sections(
        case["report"]["full_report_json"], status=case["report"]["status"],
    )
    baseline_result = next(section for section in baseline if section["kind"] == "result")

    artifacts["ai_suggestions"]["dropped"] = {"visual": {"camera_move": 2}}
    sections = export_pdf.build_pdf_sections(
        case["report"]["full_report_json"], status=case["report"]["status"],
    )
    result = next(section for section in sections if section["kind"] == "result")
    ai = next(section for section in sections if section["kind"] == "ai_suggestions")

    assert result["label"] == baseline_result["label"] == "Checks suggested"
    assert len(ai["items"]) == 1


def test_toggle_off_has_no_suggestions_or_dropped_key():
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    artifacts = _artifacts("off")
    with patch("worker.orchestrator.review_audio", side_effect=AssertionError("must not run")), \
         patch("worker.orchestrator.review_brand", side_effect=AssertionError("must not run")), \
         patch("worker.orchestrator.load_rules", return_value={}):
        orchestrator._run_qc_judge(_ctx(), artifacts)

    assert "ai_suggestions" not in artifacts
    assert "dropped" not in artifacts




def test_the_prompts_also_forbid_each_category():
    from pathlib import Path

    prompts = Path(__file__).resolve().parents[1] / "prompts"
    for name in ("visual_prompt.txt", "brand_prompt.txt", "audio_prompt.txt"):
        source = (prompts / name).read_text(encoding="utf-8")
        assert "imperative" in source.lower(), name
        assert "evidence" in source, name
        for forbidden in ("price", "cta", "logo"):
            assert forbidden not in source.lower(), (name, forbidden)


# --------------------------------------------------------------------------- #
# Step 4: failures never fail the report, and finder spend is capped
# --------------------------------------------------------------------------- #
def _finder_failure(exc: BaseException):
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    artifacts = _artifacts("on")
    with patch("worker.orchestrator.review_audio", side_effect=exc), \
         patch("worker.orchestrator.review_brand", side_effect=exc), \
         patch("worker.orchestrator.load_rules", return_value={}):
        report = orchestrator._run_qc_judge(_ctx(), artifacts)
    artifacts["findings"] = report
    return orchestrator, artifacts, report


@pytest.mark.parametrize(
    ("exc", "reason"),
    [
        (RuntimeError("boom"), "RuntimeError"),
        (TimeoutError("timed out"), "timeout"),
        (QuotaExhausted("mock-model", 429), "quota"),
    ],
)
def test_a_finder_failure_never_fails_the_report(exc, reason):
    _orchestrator, artifacts, report = _finder_failure(exc)

    assert report["verdict"] == "READY"
    assert report["check_count"] == 0
    note = artifacts["ai_suggestions"]["note"]
    assert note == f"AI review did not run ({reason})"
    assert all(_is_degrading_warning(warning) is False for warning in artifacts["warnings"])
    failed_stages = sorted({
        str(warning.get("stage") or "?")
        for warning in artifacts["warnings"]
        if _is_degrading_warning(warning)
    })
    assert failed_stages == []

    pdf_sections = export_pdf.build_pdf_sections(
        {"status": "completed", "artifacts": artifacts}, status="completed",
    )
    note_section = next(section for section in pdf_sections if section["kind"] == "note")
    assert note_section["sentence"] == note


class _StatusError(RuntimeError):
    def __init__(self, status: int):
        self.status_code = status
        super().__init__("boom")


class _ReadTimeout(Exception):
    pass


def test_failure_reason_prefers_the_http_status():
    reason = AnalysisOrchestrator._ai_finder_failure_reason

    assert reason(_StatusError(429)) == "quota"
    assert reason(_StatusError(402)) == "quota"
    assert reason(_StatusError(504)) == "timeout"
    assert reason(_StatusError(408)) == "timeout"


def test_failure_reason_uses_timeout_types_before_messages():
    reason = AnalysisOrchestrator._ai_finder_failure_reason

    assert reason(TimeoutError("no status")) == "timeout"
    assert reason(_ReadTimeout("library timeout class")) == "timeout"


def test_failure_reason_fallback_matches_whole_words_only():
    reason = AnalysisOrchestrator._ai_finder_failure_reason

    assert reason(RuntimeError("took 4290 ms")) == "RuntimeError"
    assert reason(RuntimeError("quota exceeded")) == "quota"
    assert reason(RuntimeError("the call timed out")) == "timeout"
    assert reason(ValueError("something else")) == "ValueError"


def test_the_cost_cap_skips_the_remaining_finders_and_keeps_partial_results():
    cost_router = CostRouter(persist=False)
    cost_router.records.append(UsageRecord(
        job_id="job-ai-suggestions",
        provider="gemini",
        model="mock-visual",
        input_tokens=10,
        output_tokens=10,
        estimated_cost_usd=0.30,
        stage="visual_review",
    ))
    orchestrator = AnalysisOrchestrator(cost_router=cost_router)
    artifacts = _artifacts("on")
    artifacts["ai_suggestions"] = {
        "items": [{
            "id": "ai-visual-1",
            "source": "ai_finder",
            "agent": "visual",
            "measured": False,
            "title": "Partial result",
            "evidence": "A shadow at 2.0s.",
            "timestamp_start_sec": 2.0,
            "timestamp_end_sec": 4.0,
        }],
        "reasons": [],
        "status": "ok",
        "note": None,
    }
    with patch("worker.orchestrator.review_audio", side_effect=AssertionError("must not run")) as audio, \
         patch("worker.orchestrator.review_brand", side_effect=AssertionError("must not run")) as brand, \
         patch("worker.orchestrator.load_rules", return_value={}):
        report = orchestrator._run_qc_judge(_ctx(), artifacts)

    audio.assert_not_called()
    brand.assert_not_called()
    assert report["verdict"] == "READY"
    assert artifacts["ai_suggestions"]["items"][0]["title"] == "Partial result"
    assert artifacts["ai_suggestions"]["status"] == "partial"
    assert "cost cap reached" in artifacts["ai_suggestions"]["note"]
    assert all(_is_degrading_warning(warning) is False for warning in artifacts["warnings"])

    sections = export_pdf.build_pdf_sections(
        {"status": "completed", "artifacts": artifacts}, status="completed",
    )
    note = next(section for section in sections if section["kind"] == "note")
    assert "cost cap reached" in note["sentence"]


def test_the_finder_cap_is_soft_so_later_finders_skip(monkeypatch):
    """The first finder may overspend; the cap is checked before the next call."""
    monkeypatch.delenv("AI_FINDERS_MAX_COST_USD", raising=False)
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    ctx = _ctx()
    artifacts = _artifacts("on")
    artifacts["preprocessor"]["keyframes"] = [{"timestamp_sec": 0.0, "path": "kf.jpg"}]

    def fake_review_visual(*args, **kwargs):
        orchestrator.cost_router.records.append(UsageRecord(
            job_id=ctx.job_id,
            provider="gemini",
            model="mock-visual",
            input_tokens=10,
            output_tokens=10,
            estimated_cost_usd=0.40,
            stage="visual_review",
        ))
        return {"findings": [_valid_finding(1)], "warnings": [], "degraded": False}

    with patch("agents.visual.review_visual", side_effect=fake_review_visual):
        orchestrator._run_multimodal_vision(ctx, artifacts)

    assert orchestrator._ai_finder_spend(ctx.job_id) == 0.40
    assert len(artifacts["ai_suggestions"]["items"]) == 1

    with patch("worker.orchestrator.review_audio", side_effect=AssertionError("must skip")) as audio, \
         patch("worker.orchestrator.review_brand", side_effect=AssertionError("must skip")) as brand, \
         patch("worker.orchestrator.load_rules", return_value={}):
        report = orchestrator._run_qc_judge(ctx, artifacts)

    audio.assert_not_called()
    brand.assert_not_called()
    assert report["verdict"] == "READY"
    assert report["must_fix_count"] == 0
    assert report["check_count"] == 0
    assert report["prediction_status"] == "UNLOCKED"
    assert artifacts["ai_suggestions"]["items"][0]["title"] == "Brighten shot 1"
    assert "cost cap reached" in artifacts["ai_suggestions"]["note"]
    assert artifacts["ai_suggestions"]["status"] == "partial"
    assert all(_is_degrading_warning(warning) is False for warning in artifacts["warnings"])


def test_the_default_finder_cap_is_thirty_cents(monkeypatch):
    monkeypatch.delenv("AI_FINDERS_MAX_COST_USD", raising=False)
    assert ai_finders_max_cost_usd() == 0.30
    monkeypatch.setenv("AI_FINDERS_MAX_COST_USD", "0.75")
    assert ai_finders_max_cost_usd() == 0.75
    monkeypatch.setenv("AI_FINDERS_MAX_COST_USD", "not-a-number")
    assert ai_finders_max_cost_usd() == 0.30


def _fake_gemini_client(captured: dict):
    class Models:
        def generate_content(self, **kwargs):
            captured.update(kwargs)
            return SimpleNamespace(
                text='{"ok": true}',
                usage_metadata=SimpleNamespace(
                    prompt_token_count=1,
                    candidates_token_count=1,
                    thoughts_token_count=0,
                    total_token_count=2,
                    prompt_tokens_details=[],
                ),
            )

    return SimpleNamespace(models=Models())


@pytest.mark.parametrize(
    ("stage", "usage_stage"),
    [
        ("vision", "visual_review"),
        ("vision", "brand_review"),
        (None, "audio_review"),
    ],
)
def test_usage_stage_labels_the_ledger_without_changing_model_resolution(stage, usage_stage):
    captured: dict = {}
    recorded: dict = {}

    def record(model, response, fallback_text=None, usage_out=None, stage=None):
        recorded["stage"] = stage
        return 1, 1, 0, 2

    with patch("agents.base._gemini_client", return_value=_fake_gemini_client(captured)), \
         patch("agents.base.GEMINI_KEY.get_key", return_value="mock-key"), \
         patch("agents.base._record_usage", side_effect=record):
        result = call_gemini("probe", stage=stage, usage_stage=usage_stage)

    assert result == {"ok": True}
    assert recorded["stage"] == usage_stage
    assert captured["model"] == resolve_model(stage)


def test_the_alias_map_names_each_finder_stage():
    assert PIPELINE_TO_USAGE_STAGE["visual_review"] == ("visual_review",)
    assert PIPELINE_TO_USAGE_STAGE["brand_review"] == ("brand_review",)
    assert PIPELINE_TO_USAGE_STAGE["audio_review"] == ("audio_review",)


# --------------------------------------------------------------------------- #
# Step 5: proof the toggle-off path is unchanged, and suggestions are inert
# --------------------------------------------------------------------------- #
def _stored_case(name: str) -> dict:
    import json
    from pathlib import Path

    shared = Path(__file__).resolve().parents[2] / "shared" / "verdict_cases.json"
    cases = json.loads(shared.read_text(encoding="utf-8"))
    return next(case for case in cases if case["name"] == name)


def test_toggle_off_replays_the_stored_eighteen_forty_eight_job_identically():
    """Job 91a3b5be (18:48): same findings, verdict, counts and no finder spend."""
    case = _stored_case("job_91a3b5be_replay")
    full = case["report"]["full_report_json"]
    artifacts = full["artifacts"]
    stored_items = artifacts["findings"]["items"]

    assert len(stored_items) == 4
    assert sum(1 for item in stored_items if item["severity"] == "MUST_FIX") == 1
    assert sum(1 for item in stored_items if item["severity"] == "RECOMMENDED") == 3

    sections = export_pdf.build_pdf_sections(full, status=case["report"]["status"])
    result = next(section for section in sections if section["kind"] == "result")
    assert result["label"] == "Needs fixes"
    assert (result["fix"], result["check"]) == (1, 3)
    assert not any(section["kind"] == "ai_suggestions" for section in sections)

    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    replay_artifacts = _artifacts("off")
    replay_artifacts["issues"] = {"items": stored_items, "checks": artifacts["checks"]}
    with patch("worker.orchestrator.review_audio", side_effect=AssertionError("must not run")), \
         patch("worker.orchestrator.review_brand", side_effect=AssertionError("must not run")), \
         patch("worker.orchestrator.load_rules", return_value={}):
        replay = orchestrator._run_qc_judge(_ctx(), replay_artifacts)

    assert replay["verdict"] == artifacts["findings"]["verdict"]
    assert replay["must_fix_count"] == 1
    assert replay["check_count"] == 4
    assert replay["items"] == stored_items
    assert orchestrator.cost_router.records == []
    assert "ai_suggestions" not in replay_artifacts


def test_the_eighteen_forty_eight_run_details_models_are_unchanged():
    """The stored 18:48 ledger rows keep their labels; finders add their own rows."""
    audit = _StageAudit()
    for stage, model in (
        ("ocr", "gemini-3.1-pro-preview"),
        ("vision", "gemini-3.1-pro-preview"),
        ("transcribe", "gemini-3.1-pro-preview"),
        ("narrative", "gemini-3.1-pro-preview"),
        ("events", "gemini-4-argon"),
        ("intelligence", "gemini-embedding-001"),
    ):
        audit.note_model(model, provider="gemini", endpoint="generativelanguage.googleapis.com",
                         stage=stage)
    for stage in ("ocr", "quality", "qc_judge", "qc_checks", "reporting", "intelligence",
                  "speech_music", "preprocessing", "vision_events", "classification"):
        audit.start(stage)
        audit.finish(stage, 1.0, True)
    trail = audit.to_dict(warnings=[], started_at="a", finished_at="b")
    models = {stage: row["model"] for stage, row in trail["stages"].items()}

    assert models["classification"] == "gemini-3.1-pro-preview"
    assert models["vision_events"] == "gemini-4-argon"
    assert models["speech_music"] == "gemini-3.1-pro-preview"
    assert models["intelligence"] == "gemini-3.1-pro-preview + gemini-embedding-001"
    assert models["ocr"] == "gemini-3.1-pro-preview"
    assert models["quality"] is None

    audit.note_model("finder-model", stage="visual_review")
    audit.start("visual_review")
    audit.finish("visual_review", 1.0, True)
    finder = audit.to_dict(warnings=[], started_at="a", finished_at="b")["stages"]["visual_review"]
    assert finder["model"] == "finder-model"


def test_resolve_model_is_unchanged_for_every_existing_stage(monkeypatch):
    from agents.base import DEFAULT_MODEL, STAGE_MODEL_DEFAULT, STAGE_MODEL_ENV

    for env_name in (
        "GEMINI_MODEL",
        "GEMINI_MODEL_VISION",
        "GEMINI_MODEL_EVENTS",
        "GEMINI_MODEL_JUDGE",
        "GEMINI_MODEL_TRANSCRIBE",
        "GEMINI_MODEL_NARRATIVE",
        "GEMINI_MODEL_OCR",
    ):
        monkeypatch.delenv(env_name, raising=False)

    assert STAGE_MODEL_ENV == {
        "vision": "GEMINI_MODEL_VISION",
        "events": ("GEMINI_MODEL_EVENTS", "GEMINI_MODEL_VISION"),
        "judge": "GEMINI_MODEL_JUDGE",
        "transcribe": "GEMINI_MODEL_TRANSCRIBE",
        "narrative": "GEMINI_MODEL_NARRATIVE",
        "ocr": "GEMINI_MODEL_OCR",
    }
    assert STAGE_MODEL_DEFAULT == {}
    for stage in (*STAGE_MODEL_ENV, None):
        assert resolve_model(stage) == DEFAULT_MODEL
    for usage_stage in ("visual_review", "brand_review", "audio_review"):
        assert usage_stage not in STAGE_MODEL_ENV
        assert resolve_model(usage_stage) == DEFAULT_MODEL

    monkeypatch.setenv("GEMINI_MODEL_VISION", "pinned-vision")
    assert resolve_model("vision") == "pinned-vision"


def test_toggle_on_with_mocked_finders_keeps_the_same_counts_and_verdict():
    issue = {
        "source": "qc_check",
        "check_id": "resolution",
        "severity": "MUST_FIX",
        "title": "Resolution below the minimum",
        "evidence": {"status": "measured", "values": {"value": 1}},
    }
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    off_artifacts = _artifacts("off")
    off_artifacts["issues"] = {"items": [issue], "checks": {"resolution": "measured"}}
    with patch("worker.orchestrator.review_audio", side_effect=AssertionError("must not run")), \
         patch("worker.orchestrator.review_brand", side_effect=AssertionError("must not run")), \
         patch("worker.orchestrator.load_rules", return_value={}):
        off_report = orchestrator._run_qc_judge(_ctx(), off_artifacts)

    on_artifacts = _artifacts("on")
    on_artifacts["issues"] = {"items": [issue], "checks": {"resolution": "measured"}}
    with patch("worker.orchestrator.review_audio", return_value={"findings": [_finding("Lower background music")]}), \
         patch("worker.orchestrator.review_brand", return_value={"findings": [_finding("Hold product packshot")]}), \
         patch("worker.orchestrator.load_rules", return_value={}):
        on_report = orchestrator._run_qc_judge(_ctx(), on_artifacts)

    assert (on_report["verdict"], on_report["must_fix_count"], on_report["check_count"]) == (
        off_report["verdict"], off_report["must_fix_count"], off_report["check_count"],
    )
    assert on_report["items"] == off_report["items"]
    assert on_artifacts["ai_suggestions"]["items"]


def test_a_visual_finder_failure_keeps_the_report_complete():
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    artifacts = _artifacts("on")
    artifacts["preprocessor"]["keyframes"] = [{"timestamp_sec": 0.0, "path": "kf.jpg"}]
    with patch("agents.visual.review_visual", side_effect=TimeoutError("timed out")):
        stage = orchestrator._run_multimodal_vision(_ctx(), artifacts)

    assert stage["status"] == "degraded"  # no whole-video upload, as today
    assert artifacts["ai_suggestions"]["note"] == "AI review did not run (timeout)"
    assert all(_is_degrading_warning(warning) is False for warning in artifacts["warnings"])


def test_the_suggestions_present_parity_case_keeps_the_pdf_verdict():
    case = _stored_case("suggestions_present")
    sections = export_pdf.build_pdf_sections(
        case["report"]["full_report_json"], status=case["report"]["status"],
    )
    result = next(section for section in sections if section["kind"] == "result")
    assert result["label"] == case["expectedLabel"] == "Checks suggested"
    assert (result["fix"], result["check"]) == (0, 1)
    ai = next(section for section in sections if section["kind"] == "ai_suggestions")
    assert len(ai["items"]) == 1





# --------------------------------------------------------------------------- #
# measured-facts verification gate
# --------------------------------------------------------------------------- #
def _sugg(agent, title, evidence, start, end):
    return {
        "agent": agent, "title": title, "evidence": evidence,
        "timestamp_start_sec": start, "timestamp_end_sec": end,
    }


def test_overexposure_claim_is_dropped_when_the_video_never_gets_that_bright():
    from agents.ai_suggestions import verify_suggestions_against_measurements as verify

    items = [_sugg("visual", "Reduce exposure on the white box", "The box is overexposed", 9.3, 14.0)]
    dropped = {}
    assert verify(items, dropped, brightness_probe=lambda s, e: 226.0) == []
    assert dropped["visual"]["contradicted_by_measurement"] == 1
    assert verify(items, {}, brightness_probe=lambda s, e: 255.0) == items
    assert verify(items, {}, brightness_probe=lambda s, e: None) == items  # cannot measure: keep


def test_pause_claim_needs_a_measured_silence_in_the_range():
    from agents.ai_suggestions import verify_suggestions_against_measurements as verify

    items = [_sugg("audio", "Tighten the pauses between announcements", "Dead air of 5 seconds", 4.4, 22.0)]
    assert verify(items, {}, silence_probe=lambda: []) == []
    assert verify(items, {}, silence_probe=lambda: [(10.0, 12.0)]) == items
    assert verify(items, {}, silence_probe=lambda: [(30.0, 32.0)]) == []
    assert verify(items, {}, silence_probe=lambda: None) == items


def test_other_topics_are_never_touched_by_the_gate():
    from agents.ai_suggestions import verify_suggestions_against_measurements as verify

    items = [_sugg("visual", "Move the ingredient text above the face", "Text overlaps the face", 3.0, 5.0)]
    assert verify(items, {}, brightness_probe=lambda s, e: 10.0, silence_probe=lambda: []) == items


def test_same_exposure_topic_from_two_reviewers_merges():
    from agents.ai_suggestions import dedupe_ai_suggestions

    visual = _sugg("visual", "Reduce exposure or highlights on the white product box",
                   "From 9.3s to 14.0s the box is overexposed", 9.3, 14.0)
    brand = _sugg("brand", "Adjust the exposure on the Medicube packaging",
                  "Between 0:10 and 0:14 the box is overexposed", 10.0, 14.0)
    merged = dedupe_ai_suggestions([visual, brand])
    assert len(merged) == 1
    assert merged[0]["agent"] == "visual"
    assert merged[0]["also_flagged_by"] == ["brand"]


def test_ocr_prompt_version_falls_back_to_the_sensor_hash():
    from worker.orchestrator import _StageAudit

    audit = _StageAudit()
    audit.start("ocr")
    audit.finish("ocr", 12.0, True)
    audit.prompt_versions["ocr"] = "a1b2c3d4"
    row = audit.to_dict([], "2026-12-12T08:00:00+00:00", "2026-12-12T08:01:00+00:00")["stages"]["ocr"]
    assert row["prompt_version"] == "a1b2c3d4"

    # A prompt text that did reach the sink wins over the fallback.
    audit.note_prompt("real prompt")
    audit.current = "ocr"
    audit.prompts["ocr"] = ["real prompt"]
    row = audit.to_dict([], "x", "y")["stages"]["ocr"]
    assert row["prompt_version"] != "a1b2c3d4"


def test_finders_receive_the_measured_facts_in_their_prompt(monkeypatch):
    from agents import audio, brand, visual

    seen = {}

    def fake(name):
        def call(prompt, *args, **kwargs):
            seen[name] = prompt
            return {"findings": []}
        return call

    monkeypatch.setattr(visual, "call_gemini", fake("visual"))
    monkeypatch.setattr(brand, "call_gemini", fake("brand"))
    monkeypatch.setattr(audio, "call_gemini", fake("audio"))
    facts = "- Silences of 1 second or longer: none found."

    visual.review_visual([], content_type="product", video=object(), measured_facts=facts)
    brand.review_brand([], "hello", {"products": []}, video=object(), measured_facts=facts)
    audio.review_audio({"text": "hi", "segments": []}, {}, content_type="product", measured_facts=facts)

    for name in ("visual", "brand", "audio"):
        assert facts in seen[name], name
    assert "cannot hear the" in seen["audio"]

    visual.review_visual([], content_type="product", video=object())
    assert "(none measured)" in seen["visual"]


def test_measured_facts_state_the_voice_vs_music_gap_only_when_measured(monkeypatch):
    import worker.orchestrator as orchestrator_module

    monkeypatch.setattr(orchestrator_module, "measure_silences", lambda _p: [])

    class Ctx:
        video_path = "x.mp4"

    def facts(voice_music):
        artifacts = {"audio": {"voice_music": voice_music}}
        return orchestrator_module.AnalysisOrchestrator()._measured_facts_text(Ctx(), artifacts)

    above = facts({"measured": True, "voice_present": True, "voice_minus_music_db": 4.8})
    assert "the voice is 4.8 dB above the music" in above
    below = facts({"measured": True, "voice_present": True, "voice_minus_music_db": -2.0})
    assert "the voice is 2.0 dB below the music" in below
    assert "Voice: none detected" in facts({"measured": True, "voice_present": False})
    # Not measured: no voice/music claim at all, so the AI cannot be told a made-up number.
    unmeasured = facts({"measured": False, "reason": "disabled"})
    assert "Voice" not in unmeasured and "voice" not in unmeasured


# --------------------------------------------------------------------------- #
# Strict mode: a dummy model answer (no API call) through the real pipeline
# --------------------------------------------------------------------------- #
def _dummy_model_answer() -> tuple[list[dict], list[dict], list[dict]]:
    """What three reviewers might plausibly return for a 30 s video, good and bad mixed."""
    def item(title, start, end, evidence):
        return {"title": title, "evidence": evidence,
                "timestamp_start_sec": start, "timestamp_end_sec": end}

    visual = [
        item("Move the ingredient caption above the face", 3.0, 5.0,
             "At 3 s the caption sits over the chin and is hard to read."),
        item("Reduce the blown highlights on the forehead", 12.0, 14.0,
             "At 12 s the forehead is clipped to white."),                   # contradicted by a probe
        item("Trim the shaky pan", 8.0, 9.0, "The camera shake at 8 s is distracting."),  # camera move
        item("Shorten the end card", 95.0, 96.0, "The end card lingers."),   # after the video ends
        item("Enlarge the product label", 20.0, 22.0,
             "At 20 s the label is small against the shelf behind it."),
        item("Tighten the pause after the intro", 24.0, 25.0,
             "At 24 s there is a long still frame before the next shot."),
    ]
    brand = [
        item("Move the ingredient caption above the face", 3.0, 5.0,
             "The caption covers the chin at 3 s."),                         # same as visual's first
        item("Show the Rs. 1,990 price", 27.0, 28.0, "The price is missing."),  # price: never raised
    ]
    audio = [
        item("Lower the music under the voice", 6.0, 10.0,
             "From 6 s the music competes with the spoken words."),
        item("Add a short pause", 10.0, 12.0, ""),                          # no evidence
    ]
    return visual, brand, audio


def test_a_dummy_model_answer_ends_as_a_short_verified_list(tmp_path):
    video = tmp_path / "dummy.mp4"
    video.write_bytes(b"x")
    orchestrator = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    artifacts = _artifacts("on")
    artifacts["preprocessor"]["duration_sec"] = 30.0
    visual, brand, audio = _dummy_model_answer()

    for agent, findings in (("visual", visual), ("brand", brand), ("audio", audio)):
        orchestrator._record_ai_suggestions(artifacts, agent, findings)
    with patch("worker.orchestrator.measure_peak_brightness",
               side_effect=lambda path, start, end: 180.0 if start == 12.0 else 255.0), \
         patch("worker.orchestrator.measure_silences", return_value=None):
        orchestrator._finalize_ai_suggestions(artifacts, str(video))

    bucket = artifacts["ai_suggestions"]
    titles = [row["title"] for row in bucket["items"]]
    # strict: at most 3, every one real, timed inside the video, with evidence
    assert len(titles) == MAX_SUGGESTIONS_PER_VIDEO == 3
    # the dropped claims did not take a good one's place: the visual list is cut AFTER checking
    assert titles == [
        "Move the ingredient caption above the face",
        "Enlarge the product label",
        "Tighten the pause after the intro",
    ]
    for row in bucket["items"]:
        assert row["measured"] is False and row["evidence"] and row["timestamp_start_sec"] <= 30.0
    forbidden_titles = {"Reduce the blown highlights on the forehead", "Trim the shaky pan",
                        "Shorten the end card", "Show the Rs. 1,990 price", "Add a short pause"}
    assert not forbidden_titles & set(titles)
    # the audit says why each one left
    dropped = bucket["dropped"]
    assert dropped["visual"]["camera_move"] == 1
    assert dropped["visual"]["outside_video"] == 1
    assert dropped["visual"]["contradicted_by_measurement"] == 1
    assert dropped["brand"]["price"] == 1
    assert dropped["audio"]["no_evidence"] == 1


def test_a_timestamp_past_the_end_of_the_video_is_dropped_and_counted():
    from agents.ai_suggestions import verify_suggestions_against_measurements

    dropped: dict = {}
    kept = verify_suggestions_against_measurements(
        [{"agent": "visual", "title": "Shorten the end card", "evidence": "x", "timestamp_start_sec": 40.0},
         {"agent": "visual", "title": "Move the caption up", "evidence": "x", "timestamp_start_sec": 30.5}],
        dropped, duration_sec=30.0,
    )
    assert [row["title"] for row in kept] == ["Move the caption up"]     # 30.5 s is within the 1 s tolerance
    assert dropped == {"visual": {"outside_video": 1}}
    # unknown duration: nothing is dropped
    assert len(verify_suggestions_against_measurements(
        [{"agent": "visual", "title": "Shorten it", "evidence": "x", "timestamp_start_sec": 400.0}],
        None, duration_sec=None)) == 1


def test_the_prompts_state_the_same_cap_as_the_code_and_allow_an_empty_answer():
    from pathlib import Path

    prompts = Path(__file__).resolve().parents[1] / "prompts"
    for name in ("visual_prompt.txt", "brand_prompt.txt", "audio_prompt.txt"):
        text = (prompts / name).read_text(encoding="utf-8")
        assert f"at most {MAX_SUGGESTIONS_PER_VIDEO} items" in text, name
        assert '"findings": []' in text, name
        assert "Never contradict the measured facts" in text, name
