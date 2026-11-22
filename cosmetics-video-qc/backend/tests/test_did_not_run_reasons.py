"""RUN 5n / Step 3: the PDF says WHY a check did not run.

The worker already stores the reason on a ``qc_check_unavailable`` warning. The
PDF used to print only the check NAME, so the reader saw "Sustained soft audio"
with no explanation — and the label was wrong, because the check measures video
sharpness, not audio.
"""

from __future__ import annotations

import json
from pathlib import Path

from export import export_pdf

SHARED = Path(__file__).resolve().parents[2] / "shared" / "verdict_cases.json"

REAL_WARNING = {
    "agent": "qc_checks",
    "stage": "qc_checks",
    "check_id": "sustained_soft",
    "warning_type": "qc_check_unavailable",
    "message": (
        "sustained_soft could not run: the sharpness measurement has no value "
        "(resolution too low to rate (576 px wide))"
    ),
}


def _report(checks, warnings=None):
    return {
        "status": "completed",
        "artifacts": {
            "checks": checks,
            "warnings": warnings if warnings is not None else [REAL_WARNING],
            "findings": {"items": []},
        },
    }


def test_the_label_no_longer_calls_a_sharpness_check_audio():
    assert export_pdf.CHECK_LABELS["sustained_soft"] == "Sustained soft focus"
    assert "audio" not in export_pdf.CHECK_LABELS["sustained_soft"].lower()


def test_the_reason_is_paired_with_its_check_from_the_stored_warning():
    rows = export_pdf.unavailable_check_reasons(
        _report({"sustained_soft": "unavailable", "resolution": "measured"})
    )
    assert len(rows) == 1
    assert rows[0]["id"] == "sustained_soft"
    assert rows[0]["label"] == "Sustained soft focus"
    assert "sharpness measurement has no value" in rows[0]["reason"]
    # The raw stage code is stripped, so the note reads as a sentence.
    assert "could not run" not in rows[0]["reason"]


def test_a_measured_check_gets_no_reason():
    rows = export_pdf.unavailable_check_reasons(
        _report({"sustained_soft": "measured", "resolution": "measured"})
    )
    assert rows == []


def test_without_a_stored_warning_no_reason_is_invented():
    rows = export_pdf.unavailable_check_reasons(
        _report({"sustained_soft": "unavailable"}, warnings=[])
    )
    assert len(rows) == 1
    assert rows[0]["reason"] == ""


def test_a_warning_for_a_different_check_is_not_borrowed():
    warning = dict(REAL_WARNING, check_id="resolution")
    rows = export_pdf.unavailable_check_reasons(
        _report({"sustained_soft": "unavailable"}, warnings=[warning])
    )
    assert rows[0]["reason"] == ""


def test_only_qc_check_unavailable_warnings_count_as_a_reason():
    warning = dict(REAL_WARNING, warning_type="agent_failure")
    rows = export_pdf.unavailable_check_reasons(
        _report({"sustained_soft": "unavailable"}, warnings=[warning])
    )
    assert rows[0]["reason"] == ""


def test_the_degraded_section_carries_the_reasons_for_the_renderer():
    sections = export_pdf.build_pdf_sections(
        _report({"sustained_soft": "unavailable"}), status="completed"
    )
    degraded = next(section for section in sections if section["kind"] == "degraded")
    assert degraded["check_names"] == ["Sustained soft focus"]
    assert degraded["check_reasons"][0]["reason"].startswith("the sharpness measurement")


def test_the_real_job_section_explains_the_low_resolution_cause():
    """Job 91a3b5be: 576 px wide, so sharpness could not be rated."""
    cases = json.loads(SHARED.read_text(encoding="utf-8"))
    case = next(c for c in cases if c["name"] == "job_91a3b5be_replay")
    full = case["report"]["full_report_json"]
    # The shared fixture carries the checks but not the warning, so add the real
    # production warning to prove the end-to-end rendering path.
    full["artifacts"]["warnings"] = [REAL_WARNING]
    sections = export_pdf.build_pdf_sections(full, status=case["report"]["status"])
    degraded = next(section for section in sections if section["kind"] == "degraded")
    assert "Sustained soft focus" in degraded["check_names"]
    assert "576 px wide" in degraded["check_reasons"][0]["reason"]
