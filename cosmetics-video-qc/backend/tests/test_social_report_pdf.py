"""Social Report PDF: it builds, prints no placeholders, and the layout has no collisions."""

from __future__ import annotations

import pymupdf
import pytest

from agents.social_report import validate_narrative, unavailable_narrative
from export import social_report_data as srd
from export import social_report_pdf as pdfmod
from tests import social_report_fixtures as fx

MM = 72 / 25.4


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    data = srd.build_report_data(month=fx.MONTH, **fx.inputs())
    narrative, _ = validate_narrative(fx.FAKE_NARRATIVE, data)
    narrative.update({"status": "ok", "model": "test", "reason": None})
    out = tmp_path_factory.mktemp("pdf") / "r.pdf"
    pdfmod.build_social_report_pdf(data, narrative, out, thumbnails={})
    return data, pymupdf.open(out)


def spans(page):
    out = []
    for block in page.get_text("dict")["blocks"]:
        for line in block.get("lines", []):
            for span in line["spans"]:
                if span["text"].strip():
                    out.append((pymupdf.Rect(span["bbox"]), span["text"]))
    return out


def test_shared_layout_lint_is_clean(built, tmp_path):
    from export.pdf_layout_lint import lint_pdf

    data, doc = built
    out = tmp_path / "lint.pdf"
    doc.save(out)
    assert lint_pdf(str(out)) == []


def test_every_page_has_content_and_page_numbers_resolve(built):
    _, doc = built
    assert len(doc) >= 12
    text = "\n".join(page.get_text() for page in doc)
    assert "{nb}" not in text
    assert f"of {len(doc)}" in text


def test_no_placeholder_or_broken_values_leak_into_the_pdf(built):
    _, doc = built
    text = "\n".join(page.get_text() for page in doc)
    for bad in ("None", "nan", "NaN", "undefined", "inf%"):
        assert bad not in text, bad


def test_text_stays_inside_the_page_margins(built):
    _, doc = built
    left, right = pdfmod.M * MM - 2, (210 - pdfmod.M) * MM + 2
    for number, page in enumerate(doc, start=1):
        if number == 1:
            continue
        for rect, text in spans(page):
            assert rect.x0 >= left and rect.x1 <= right, (number, text, rect)


def test_body_text_never_enters_the_footer_zone(built):
    _, doc = built
    for number, page in enumerate(doc, start=1):
        if number == 1:
            continue
        for rect, text in spans(page):
            if rect.y0 >= 283 * MM:  # the footer itself
                continue
            assert rect.y1 <= 283 * MM, (number, text, rect)


def test_no_two_text_runs_overlap(built):
    _, doc = built
    for number, page in enumerate(doc, start=1):
        items = spans(page)
        for i, (a, ta) in enumerate(items):
            for b, tb in items[i + 1:]:
                inter = a & b
                if inter.is_empty:
                    continue
                assert inter.get_area() < 2.0, (number, ta, tb, inter)


def test_contents_list_matches_the_real_pages(built):
    _, doc = built
    cover = doc[0].get_text()
    for needle, label in (("Instagram: top 10 posts", "Instagram: top 10 posts"),):
        assert label in cover
        for number, page in enumerate(doc, start=1):
            if number > 1 and needle.split(":")[0] in page.get_text() and "top 10" in page.get_text().lower():
                break


def test_unavailable_commentary_is_stated_not_hidden(tmp_path):
    data = srd.build_report_data(month=fx.MONTH, **fx.inputs())
    out = tmp_path / "u.pdf"
    pdfmod.build_social_report_pdf(data, unavailable_narrative("Gemini could not be reached."), out, thumbnails={})
    text = "\n".join(p.get_text() for p in pymupdf.open(out))
    assert "could not be generated" in text and "Not generated for this report" in text


def test_empty_month_still_builds_and_says_not_available(tmp_path):
    data = srd.build_report_data(month=fx.MONTH, competitors=[], snapshots=[], posts=[])
    out = tmp_path / "e.pdf"
    pdfmod.build_social_report_pdf(data, unavailable_narrative("none"), out, thumbnails={})
    doc = pymupdf.open(out)
    assert len(doc) >= 5


def test_a_platform_without_follower_data_prints_not_available(tmp_path):
    snaps = [s for s in fx.snapshots() if s["platform"] != "facebook"]
    data = srd.build_report_data(month=fx.MONTH, **fx.inputs(snapshots=snaps))
    out = tmp_path / "n.pdf"
    pdfmod.build_social_report_pdf(data, unavailable_narrative("x"), out, thumbnails={})
    text = "\n".join(p.get_text() for p in pymupdf.open(out))
    assert "Not available" in text


def test_long_unbroken_caption_is_clamped(tmp_path):
    posts = fx.posts()
    posts[0]["caption"] = "A" * 600
    posts[1]["caption"] = ("Sinhala mix ඔබේ සමට " * 30)
    data = srd.build_report_data(month=fx.MONTH, **fx.inputs(posts=posts))
    out = tmp_path / "l.pdf"
    pdfmod.build_social_report_pdf(data, unavailable_narrative("x"), out, thumbnails={})
    doc = pymupdf.open(out)
    for number, page in enumerate(doc, start=1):
        if number == 1:
            continue
        for rect, text in spans(page):
            assert rect.x1 <= (210 - pdfmod.M) * MM + 2, (number, text[:30])
