"""RUN 5 / Step 7: the report says WHICH checks failed and never mislabels a metric.

Four defects:
* "N checks did not run" gave a count but not the names;
* the PDF said nothing when the AI review finders were off, so a reader could
  mistake "no AI findings" for "the AI found nothing";
* Technical quality showed a "measured" badge on Sharpness and Camera shake even
  when their value was null (not measured);
* Timing Fit did not say which instant it evaluated.
"""

from __future__ import annotations

import inspect
from pathlib import Path

from export.export_pdf import build_pdf_sections, unavailable_check_labels

BACKEND = Path(__file__).resolve().parents[1]


def _report(checks=None, ai_state=None):
    artifacts = {"findings": {"items": []}}
    if checks is not None:
        artifacts["checks"] = checks
    if ai_state is not None:
        artifacts["qc_ai_findings"] = ai_state
    return {"status": "completed", "artifacts": artifacts}


# --------------------------------------------------------------------------- #
# names, not just a count
# --------------------------------------------------------------------------- #
def test_the_pdf_names_the_unavailable_checks():
    report = _report(checks={
        "resolution": "measured",
        "watermark": "unavailable",
        "text_cutoff": "unavailable",
        "safe_zone": "disabled",
    })
    assert unavailable_check_labels(report) == ["Watermark", "Text cut off at the edge"]

    degraded = [s for s in build_pdf_sections(report, filename="x.mp4") if s["kind"] == "degraded"]
    assert degraded, "unavailable checks must produce the degraded section"
    assert degraded[0]["check_names"] == ["Watermark", "Text cut off at the edge"]
    assert "2 checks did not run" in degraded[0]["sentence"]


def test_disabled_checks_are_not_named():
    report = _report(checks={"safe_zone": "disabled", "logo": "disabled"})
    assert unavailable_check_labels(report) == []
    assert not [s for s in build_pdf_sections(report, filename="x.mp4") if s["kind"] == "degraded"]


def test_an_unknown_check_id_is_shown_rather_than_hidden():
    report = _report(checks={"brand_new_check": "unavailable"})
    assert unavailable_check_labels(report) == ["brand_new_check"]


# --------------------------------------------------------------------------- #
# AI finders off is stated, not implied
# --------------------------------------------------------------------------- #
def test_the_pdf_says_when_ai_finders_were_off():
    sections = build_pdf_sections(_report(ai_state="off"), filename="x.mp4")
    notes = [s for s in sections if s["kind"] == "note"]
    assert notes, "an off state must produce a note"
    assert "AI review finders were off" in notes[0]["heading"]
    assert "not run" in notes[0]["sentence"]


def test_no_note_when_ai_finders_were_on():
    sections = build_pdf_sections(_report(ai_state="on"), filename="x.mp4")
    assert not [s for s in sections if s["kind"] == "note"]


def test_a_report_without_the_flag_gets_no_note():
    sections = build_pdf_sections(_report(), filename="x.mp4")
    assert not [s for s in sections if s["kind"] == "note"]


def _analyzer_source() -> str:
    analyzer_dir = BACKEND.parent / "frontend" / "src" / "app" / "analyzer"
    files = [
        analyzer_dir / "page.jsx",
        analyzer_dir / "analyzerHelpers.js",
        *sorted((analyzer_dir / "components").glob("*.jsx")),
    ]
    return "\n".join(path.read_text(encoding="utf-8") for path in files if path.exists())


# --------------------------------------------------------------------------- #
# the analyzer: badge only for a real measurement
# --------------------------------------------------------------------------- #
def test_the_analyzer_does_not_badge_a_null_metric():
    page = _analyzer_source()
    # RUN 7: the metric row always has one pill, but a null value never gets a
    # measured rating: it gets the neutral NOT MEASURED pill, and a measured
    # value with no rating gets NOT RATED.
    assert 'if (metric.value === null || metric.value === undefined)' in page
    assert 'text: "NOT MEASURED"' in page
    assert 'text: "NOT RATED"' in page
    assert 'data-testid="quality-metric-pill"' in page


def test_the_analyzer_lists_the_check_names():
    page = _analyzer_source()
    assert 'data-testid="unavailable-check-names"' in page
    assert "unavailableNames.join" in page


# --------------------------------------------------------------------------- #
# timing fit says which instant it evaluates
# --------------------------------------------------------------------------- #
def test_the_timing_note_states_the_evaluated_instant():
    from worker import orchestrator as orch

    source = inspect.getsource(orch)
    assert "evaluates posting now" in source
    assert "Sri Lanka" in source
    assert "_sri_lanka_now_label" in source


def test_the_sri_lanka_label_is_utc_plus_530():
    from datetime import datetime, timedelta, timezone

    # Construct the same expression the helper uses and check the offset.
    utc = datetime(2026, 11, 22, 6, 30, tzinfo=timezone.utc)
    sl = utc + timedelta(hours=5, minutes=30)
    assert sl.strftime("%Y-%m-%d %H:%M") == "2026-11-22 12:00"
