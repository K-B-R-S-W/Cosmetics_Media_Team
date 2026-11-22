"""RUN 5n / Step 2: one verdict across every surface.

The defect this pins: job 91a3b5be had 1 must-fix AND one unavailable check
(sustained_soft). The detail page said "Incomplete review" while History said
"Needs fixes" for the same job, because each surface chose its own rule.

The approved precedence is
    Needs fixes  >  Incomplete review  >  Checks suggested  >  Passed
with "N checks did not run" reported as a SEPARATE note.

The Python PDF and the JavaScript app must agree, so the same cases are asserted
on both sides (frontend/tests/verdictParity.test.mjs carries the mirror).
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from export import export_pdf

SHARED = Path(__file__).resolve().parents[2] / "shared" / "verdict_cases.json"


def _load_cases() -> list[dict]:
    return json.loads(SHARED.read_text(encoding="utf-8"))


CASES = _load_cases()


def test_the_shared_case_file_covers_every_precedence_branch():
    names = {case["name"] for case in CASES}
    assert {
        "fix_and_unavailable",
        "only_unavailable",
        "only_checks",
        "clean",
        "old_report_without_checks",
        "job_91a3b5be_replay",
    } <= names


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_the_pdf_label_follows_the_shared_precedence(case):
    sections = export_pdf.build_pdf_sections(
        case["report"]["full_report_json"],
        status=case["report"]["status"],
    )
    result = next(section for section in sections if section["kind"] == "result")
    assert result["label"] == case["expectedLabel"], case["name"]


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_the_pdf_keeps_the_gap_as_a_separate_note(case):
    """The note must never replace the verdict, and never appear when clean."""
    sections = export_pdf.build_pdf_sections(
        case["report"]["full_report_json"],
        status=case["report"]["status"],
    )
    note = next((section for section in sections if section["kind"] == "degraded"), None)
    # 0 means "nothing is missing", so there must be no note at all. A non-zero
    # count must produce a note naming the check.
    if case["expectedChecksDidNotRun"] == 0:
        assert note is None, case["name"]
        return
    assert note is not None, case["name"]
    names = note.get("check_names") or []
    joined = ", ".join(names)
    assert case["expectedNoteContains"] in f"{note['sentence']} {joined}", case["name"]


def test_a_must_fix_is_red_even_when_a_check_did_not_run():
    """The colour follows the label, not a second ordering of its own."""
    fill, ink = export_pdf._result_colors("Needs fixes", 1, 1, True)
    assert (fill, ink) == (
        export_pdf.SWATCH["must_fix"]["fill"],
        export_pdf.SWATCH["must_fix"]["ink"],
    )


def test_the_real_job_now_reads_needs_fixes():
    """The exact production row: 1 FIX, sustained_soft unavailable, status completed."""
    case = next(c for c in CASES if c["name"] == "job_91a3b5be_replay")
    sections = export_pdf.build_pdf_sections(
        case["report"]["full_report_json"], status=case["report"]["status"]
    )
    result = next(section for section in sections if section["kind"] == "result")
    assert result["label"] == "Needs fixes"
    assert result["fix"] == 1
    note = next(section for section in sections if section["kind"] == "degraded")
    assert "Sustained" in " ".join(note["check_names"])
