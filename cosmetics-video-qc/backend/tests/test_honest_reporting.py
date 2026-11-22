"""RUN 4 / Step 5: honest reporting.

Four lies are pinned here:
* a deliberately skipped stage reported "ok";
* the timeline said "0 events" for a stage that never ran;
* "N checks did not run" counted degraded stages (2) instead of unavailable checks (5);
* a run detail said the model was "unknown" with no provider or endpoint.
"""

from __future__ import annotations

from export.export_pdf import (
    build_pdf_sections,
    degraded_sentence,
    unavailable_check_count,
)
from worker.orchestrator import _StageAudit


def _report(checks=None, stages=None, events=None):
    artifacts = {
        "audit": {"stages": stages or {}},
        "findings": {"items": []},
    }
    if checks is not None:
        artifacts["checks"] = checks
    if events is not None:
        artifacts["events"] = events
    return {"status": "completed", "artifacts": artifacts}


# --------------------------------------------------------------------------- #
# the audit: skipped is its own status, and the model names what ran
# --------------------------------------------------------------------------- #
def test_a_skipped_stage_reports_skipped_not_ok():
    audit = _StageAudit()
    audit.skip("visual_review", "AI finders are off")
    trail = audit.to_dict(warnings=[], started_at="a", finished_at="b")
    assert trail["stages"]["visual_review"]["status"] == "skipped"
    assert trail["stages"]["visual_review"]["skip_reason"] == "AI finders are off"


def test_a_skipped_stage_never_flips_to_ok_even_if_finished():
    audit = _StageAudit()
    audit.skip("brand_review", "AI finders are off")
    audit.finish("brand_review", 0.0, True)
    trail = audit.to_dict(warnings=[], started_at="a", finished_at="b")
    assert trail["stages"]["brand_review"]["status"] == "skipped"


def test_a_run_detail_records_the_real_provider_and_endpoint():
    audit = _StageAudit()
    audit.start("classification")
    audit.note_model("gemini-3.1-pro-preview", provider="gemini",
                     endpoint="generativelanguage.googleapis.com")
    audit.finish("classification", 4.2, True)
    row = audit.to_dict(warnings=[], started_at="a", finished_at="b")["stages"]["classification"]
    assert row["model"] == "gemini-3.1-pro-preview"
    assert row["provider"] == "gemini"
    assert row["endpoint"] == "generativelanguage.googleapis.com"
    assert row["status"] == "ok"


def test_a_stage_with_no_model_keeps_null_rather_than_guessing():
    audit = _StageAudit()
    audit.start("quality")  # deterministic, no LLM
    audit.finish("quality", 1.0, True)
    row = audit.to_dict(warnings=[], started_at="a", finished_at="b")["stages"]["quality"]
    assert row["model"] is None
    assert row["provider"] is None


def test_a_failed_stage_still_reports_failed():
    audit = _StageAudit()
    audit.start("ocr")
    audit.finish("ocr", 2.0, False)
    row = audit.to_dict(warnings=[], started_at="a", finished_at="b")["stages"]["ocr"]
    assert row["status"] == "failed"


# --------------------------------------------------------------------------- #
# the count: unavailable CHECKS, not stages
# --------------------------------------------------------------------------- #
def test_the_pdf_counts_unavailable_checks_not_stages():
    checks = {
        "resolution": "measured",
        "loudness_range": "measured",
        "sustained_soft": "unavailable",
        "hard_clipping": "unavailable",
        "black_frames": "unavailable",
        "duration_limit": "disabled",
        "true_peak_headroom": "disabled",
    }
    report = _report(checks=checks, stages={"qc_checks": {"status": "degraded"}})
    assert unavailable_check_count(report) == 3
    sections = build_pdf_sections(report, filename="x.mp4")
    degraded = [s for s in sections if s["kind"] == "degraded"]
    assert degraded, "a degraded report must render the section"
    assert "3 checks did not run" in degraded[0]["sentence"]


def test_disabled_checks_are_not_counted_as_did_not_run():
    checks = {"duration_limit": "disabled", "true_peak_headroom": "disabled"}
    report = _report(checks=checks, stages={"qc_checks": {"status": "ok"}})
    assert unavailable_check_count(report) is None


def test_an_older_report_without_the_map_falls_back_gracefully():
    report = _report(checks=None, stages={"ocr": {"status": "failed"}})
    assert unavailable_check_count(report) is None
    sections = build_pdf_sections(report, filename="x.mp4")
    degraded = [s for s in sections if s["kind"] == "degraded"]
    assert degraded, "an old report with a failed stage still reports degraded"


def test_a_single_unavailable_check_is_singular():
    assert "1 check did not run" in degraded_sentence([], unavailable=1)


# --------------------------------------------------------------------------- #
# a skipped stage must not look like an empty successful one
# --------------------------------------------------------------------------- #
def test_a_degraded_event_pass_is_not_reported_ok():
    # The worker sets status=degraded when the whole-video pass did not run.
    report = _report(
        stages={"vision_events": {"status": "degraded"}},
        events={
            "status": "degraded",
            "video_events": [],
            "video_events_degraded": True,
            "skip_reason": "camera and transition events were read from keyframes only; "
                           "the whole-video pass did not run",
        },
    )
    sections = build_pdf_sections(report, filename="x.mp4")
    degraded = [s for s in sections if s["kind"] == "degraded"]
    assert degraded, "the camera/timeline stage did not fully run and must say so"


def test_the_events_status_is_degraded_without_a_whole_video_pass():
    """Source-level: the worker cannot report "ok" for a keyframes-only pass."""
    from pathlib import Path

    source = (Path(__file__).resolve().parents[1] / "worker" / "orchestrator.py").read_text(
        encoding="utf-8"
    )
    # RUN 5b: the status also accounts for a failed events call, so the stage can be
    # unavailable rather than a silent ok.
    assert '"unavailable" if events_failure' in source
    assert '"degraded" if video is None' in source
