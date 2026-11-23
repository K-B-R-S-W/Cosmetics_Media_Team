"""RUN 7 — report polish: label wording, layout and download name.

Everything is local: the fixture is the owner's 08:34 jade_roller report and no
network model, database or paid provider is touched.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from export import export_pdf

FIXTURE = (
    Path(__file__).resolve().parents[2]
    / "frontend" / "tests" / "fixtures" / "report-polish" / "jade_roller_report.json"
)

AI_SENTENCE = (
    "These are AI-written suggestions, not measured checks. They do not "
    "change the verdict, the FIX/CHECK counts or the prediction lock."
)


def _fixture() -> dict:
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def _sections() -> list[dict]:
    data = _fixture()
    return export_pdf.build_pdf_sections(
        data["full_report_json"],
        filename=data["filename"],
        created_at=data["created_at"],
        status=data["status"],
    )


def _pdf_text(tmp_path: Path) -> str:
    fitz = pytest.importorskip("fitz")
    data = _fixture()
    out = tmp_path / "jade_roller.pdf"
    export_pdf.build_report_pdf(
        data["full_report_json"],
        out,
        filename=data["filename"],
        created_at=data["created_at"],
        status=data["status"],
    )
    document = fitz.open(out)
    text = "\n".join(page.get_text() for page in document)
    document.close()
    return text


def test_the_ai_suggestion_heading_and_meta_drop_the_old_wording():
    ai = next(section for section in _sections() if section["kind"] == "ai_suggestions")

    assert ai["heading"] == "AI SUGGESTIONS (1)"
    assert "NOT MEASURED" not in ai["heading"]
    assert ai["sentence"] == AI_SENTENCE
    assert ai["items"][0]["measured"] is False
    assert "ai suggestion (not measured)" not in ai["sentence"].lower()
    assert export_pdf.ai_suggestion_agent_label(ai["items"][0]) == "VISUAL + BRAND"
    assert export_pdf.ai_suggestion_agent_label({"agent": "visual"}) == "visual"


def test_the_pdf_text_has_no_old_label_and_keeps_the_explanation(tmp_path):
    text = _pdf_text(tmp_path)

    assert "AI SUGGESTIONS (1)" in text
    assert "AI SUGGESTIONS (1, NOT MEASURED)" not in text
    assert "NOT MEASURED" not in text
    assert "(not measured)" not in text.lower()
    assert "00:00.0 · VISUAL + BRAND" in text
    assert "These are AI-written suggestions, not measured checks." in text
    assert "They do not change the verdict, the FIX/CHECK counts or the prediction lock." in text
