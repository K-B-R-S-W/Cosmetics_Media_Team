"""RUN 5l / Step 1: the PDF must survive a section that uses a bold heading.

The defect: `_new_pdf` registered only the regular style ("") with FPDF, while
`_draw_note` (and the section headings) call `set_font(..., style="B")`. FPDF then
raised `FPDFException: undefined font: AbhayaLibre B`, the PDF could not be produced,
and every report carrying a note — for example "AI review finders were off" — failed.

These tests fail on the old code and pass once "B" is registered.
"""

from __future__ import annotations

import ast
import re
from pathlib import Path

from export import export_pdf

BACKEND = Path(__file__).resolve().parents[1]
SOURCE = BACKEND / "export" / "export_pdf.py"


def _report_with_note() -> dict:
    """A report whose sections include a note WITH a heading (the crashing shape)."""
    return {
        "status": "completed",
        "filename": "note-heading.mp4",
        "artifacts": {
            # qc_ai_findings == "off" is what makes build_pdf_sections emit the note.
            "qc_ai_findings": "off",
            "findings": {"items": []},
            "stages": {"qc_checks": {"status": "completed"}},
        },
    }


def test_a_note_with_a_heading_renders_a_valid_pdf(tmp_path):
    sections = export_pdf.build_pdf_sections(_report_with_note())
    kinds = [section.get("kind") for section in sections]
    assert "note" in kinds, "the fixture must actually produce a note section"

    note = next(s for s in sections if s.get("kind") == "note")
    assert note.get("heading"), "the note must carry a heading, or the bold path is untested"

    out = tmp_path / "note.pdf"
    export_pdf.render_pdf(sections, str(out))

    assert out.is_file()
    data = out.read_bytes()
    assert data.startswith(b"%PDF-"), "a real PDF header"
    assert data.rstrip().endswith(b"%%EOF")
    assert len(data) > 1000


def test_the_note_heading_really_uses_the_bold_style(monkeypatch):
    """Prove the crash path is exercised, not bypassed by a fallback."""
    calls: list[tuple[str, str]] = []
    original = export_pdf.ReportPDF.set_font

    def spy(self, family, style="", size=0):
        calls.append((family, style))
        return original(self, family, style=style, size=size)

    monkeypatch.setattr(export_pdf.ReportPDF, "set_font", spy)

    sections = [s for s in export_pdf.build_pdf_sections(_report_with_note())
                if s.get("kind") == "note"]
    assert sections

    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        export_pdf.render_pdf(sections, str(Path(tmp) / "note-only.pdf"))

    assert (export_pdf.PDF_FONT_FAMILY, "B") in calls, (
        "the note heading must request the bold style, which is the style that was "
        "unregistered and crashed the render"
    )


def test_every_font_style_used_is_registered():
    """Scan the source for every (family, style) passed to set_font and check registration.

    A future section that asks for "I" or "BI" without registering it would fail the
    same way, so this guards the whole file rather than just the note.
    """
    source = SOURCE.read_text(encoding="utf-8")

    registered: set[tuple[str, str]] = set()
    for node in ast.walk(ast.parse(source)):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if not (isinstance(func, ast.Attribute) and func.attr == "add_font"):
            continue
        family = _literal(node.args[0] if node.args else None)
        style = _literal(node.args[1] if len(node.args) > 1 else None)
        if family is None or style is None:
            # add_font(PDF_FONT_FAMILY, "", ...) resolves the constant by name below.
            continue
        registered.add((family, style))

    # add_font is called with the module constants, so resolve them explicitly.
    family_name = re.search(r'^PDF_FONT_FAMILY\s*=\s*"([^"]+)"', source, re.MULTILINE)
    assert family_name, "PDF_FONT_FAMILY must be a literal"
    family = family_name.group(1)

    styles = set()
    for node in ast.walk(ast.parse(source)):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if not (isinstance(func, ast.Attribute) and func.attr == "add_font"):
            continue
        if len(node.args) > 1:
            style = _literal(node.args[1])
            if style is not None:
                styles.add(style)
        for keyword in node.keywords:
            if keyword.arg == "style":
                style = _literal(keyword.value)
                if style is not None:
                    styles.add(style)
    assert "" in styles, "the regular style must be registered"
    assert "B" in styles, "the bold style must be registered (RUN 5l)"

    # Every style requested through set_font must be in the registered set.
    used: set[str] = set()
    for node in ast.walk(ast.parse(source)):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if not (isinstance(func, ast.Attribute) and func.attr == "set_font"):
            continue
        # set_font is always called with the same family constant here.
        if node.args:
            requested = _literal(node.args[1]) if len(node.args) > 1 else None
            for keyword in node.keywords:
                if keyword.arg == "style":
                    requested = _literal(keyword.value)
            if requested is not None:
                used.add(requested)
                assert requested in styles, (
                    f'style="{requested}" is passed to set_font but never registered '
                    f"with add_font; registered: {sorted(styles)}"
                )
    # The default style, used by the many set_font(family, size=...) calls.
    used.add("")
    assert used <= styles, f"unregistered styles requested: {sorted(used - styles)}"


def _literal(node) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    return None
