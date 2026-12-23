"""Every PDF: Sinhala never overlaps, and one company never shows the other's logo."""

from __future__ import annotations

import base64

import pytest

from export import competitor_report_pdf, export_pdf, pdf_base, social_report_pdf

SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#4E9A2D"/></svg>'
SVG_B64 = base64.b64encode(SVG.encode()).decode()
SENTENCE = 'Text "ඒ ගැන හොද අවබෝධයකින්" at 18.5 s may be misspelled'


@pytest.fixture
def company(monkeypatch):
    def choose(key="", name=pdf_base.DEFAULT_BRAND_NAME, logo=""):
        monkeypatch.setenv("COMPANY_KEY", key)
        monkeypatch.setenv("BRAND_LOGO_SVG_B64", logo)
        monkeypatch.setattr(pdf_base, "BRAND_NAME", name)
    return choose


@pytest.mark.parametrize("key", ["", "cosmetics", "cosmetics-lk"])
def test_cosmetics_always_uses_its_own_logo(company, key):
    company(key, logo=SVG_B64)  # even with another company's logo in the environment
    assert pdf_base.logo_source() == str(pdf_base.LOGO_PATH)


@pytest.mark.parametrize("key, name", [
    ("supplement-vault", "Supplement Vault"), ("", "Supplement Vault"), ("supplement-vault", "Cosmetics.lk"),
])
def test_another_company_never_gets_the_cosmetics_logo(company, key, name):
    company(key, name, SVG_B64)
    assert pdf_base.logo_source().getvalue() == SVG.encode()
    for missing in ("", "not base64!", base64.b64encode(b"plain text").decode()):
        company(key, name, missing)
        assert pdf_base.logo_source() is None


def test_a_broken_logo_does_not_break_the_report(company, tmp_path):
    company("supplement-vault", "Supplement Vault", base64.b64encode(b"<svg><broken").decode())
    path = export_pdf.render_pdf([{"kind": "title", "title": "a.mp4"}], tmp_path / "a.pdf")
    assert path.stat().st_size > 1000


def test_every_report_uses_the_shared_page():
    for report in (export_pdf.ReportPDF, competitor_report_pdf.CompetitorReportPdf, social_report_pdf.SocialReportPdf):
        assert issubclass(report, pdf_base.ReportFPDF)


def test_a_line_that_starts_in_english_still_shapes_sinhala():
    pdf = export_pdf._new_pdf("a")
    pdf.set_font(export_pdf.PDF_FONT_FAMILY, size=8)
    for word in ("හොද", "අවබෝධ", "මේ", "කොළඹ"):
        alone = pdf.get_string_width(word)
        mixed = pdf.get_string_width(f"Text {word}") - pdf.get_string_width("Text ")
        assert mixed == pytest.approx(alone, abs=0.3), word
    before = pdf.text_shaping
    pdf.multi_cell(170, 5, SENTENCE)
    pdf.cell(170, 5, SENTENCE)
    assert pdf.text_shaping is before, "the next English line is shaped as before"


def test_no_drawn_vowel_sign_has_zero_width(monkeypatch):
    """The fault itself: the whole vowel sign drawn with no width over the next letter."""
    pdf = export_pdf._new_pdf("a")
    pdf.set_font(export_pdf.PDF_FONT_FAMILY, size=8)
    font_class = type(pdf.fonts[export_pdf.PDF_FONT_FAMILY.lower()])
    original, drawn = font_class.shape_text, []

    def spy(self, text, *args):
        glyphs = original(self, text, *args)
        drawn.extend(glyphs)
        return glyphs

    monkeypatch.setattr(font_class, "shape_text", spy)
    pdf.multi_cell(170, 5, SENTENCE)
    assert drawn and all(glyph["x_advance"] > 0 for glyph in drawn)


def test_joined_letters_stay_joined_in_a_single_line_cell(monkeypatch):
    joined = "මේ ප්\u200dරශ්න"
    drawn = []
    original = pdf_base.Fragment.render_with_text_shaping
    monkeypatch.setattr(
        pdf_base.Fragment, "render_with_text_shaping",
        lambda self, *args: drawn.append(self.string) or original(self, *args),
    )
    pdf = export_pdf._new_pdf("a")
    pdf.set_font(export_pdf.PDF_FONT_FAMILY, size=8)
    pdf.cell(170, 5, f"Top post: {joined} ({{nb}})")
    assert any("ප්\u200dරශ්න" in text for text in drawn), drawn
    drawn.clear()
    pdf.cell(170, 5, joined)
    assert drawn == [joined]
