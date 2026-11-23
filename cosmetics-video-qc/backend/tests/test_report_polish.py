"""RUN 7 — report polish: label wording, layout and download name.

Everything is local: the fixture is the owner's 08:34 jade_roller report and no
network model, database or paid provider is touched.
"""

from __future__ import annotations

import copy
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
    path = _render_fixture(tmp_path)
    return _text_of(path)


def _render_fixture(tmp_path: Path) -> Path:
    data = _fixture()
    out = tmp_path / "jade_roller.pdf"
    export_pdf.build_report_pdf(
        data["full_report_json"],
        out,
        filename=data["filename"],
        created_at=data["created_at"],
        status=data["status"],
    )
    return out


def _text_of(path: Path) -> str:
    fitz = pytest.importorskip("fitz")
    document = fitz.open(path)
    text = "\n".join(page.get_text() for page in document)
    document.close()
    return text


def _spans(page, *, size: float | None = None, text: str | None = None):
    out = []
    for block in page.get_text("dict")["blocks"]:
        for line in block.get("lines", []):
            for span in line.get("spans", []):
                if size is not None and abs(span["size"] - size) > 0.05:
                    continue
                if text is not None and span["text"].strip() != text:
                    continue
                out.append(span)
    return out


def _pill_rects(page):
    pills = []
    for drawing in page.get_drawings():
        rect = drawing["rect"]
        if drawing.get("fill") and 50.0 <= rect.width <= 52.0 and 12.0 <= rect.height <= 14.0:
            pills.append(rect)
    return pills


def _mm(value: float) -> float:
    return value * 72.0 / 25.4


def test_the_ai_suggestion_heading_and_meta_drop_the_old_wording():
    ai = next(section for section in _sections() if section["kind"] == "ai_suggestions")

    assert ai["heading"] == "AI SUGGESTIONS (1)"
    assert "NOT MEASURED" not in ai["heading"]
    assert ai["sentence"] == AI_SENTENCE
    assert ai["items"][0]["measured"] is False
    assert "ai suggestion (not measured)" not in ai["sentence"].lower()
    assert export_pdf.ai_suggestion_agent_label(ai["items"][0]) == "VISUAL + BRAND"
    assert export_pdf.ai_suggestion_agent_label({"agent": "visual"}) == "visual"


def test_the_pdf_fixture_is_one_page(tmp_path):
    fitz = pytest.importorskip("fitz")
    document = fitz.open(_render_fixture(tmp_path))
    assert len(document) == 1
    document.close()


def test_the_pdf_text_has_no_old_label_and_keeps_the_explanation(tmp_path):
    text = _pdf_text(tmp_path)

    assert "AI SUGGESTIONS (1)" in text
    assert "AI SUGGESTIONS (1, NOT MEASURED)" not in text
    assert "NOT MEASURED" not in text
    assert "(not measured)" not in text.lower()
    assert "00:00.0 · VISUAL + BRAND" in text
    assert "These are AI-written suggestions, not measured checks." in text
    assert "They do not change the verdict, the FIX/CHECK counts or the prediction lock." in text


def test_the_header_and_footer_extract_as_whole_words(tmp_path):
    text = _pdf_text(tmp_path)

    assert "VIDEO QC REPORT" in text
    assert "Generated" in text
    assert "Page 1 of 1" in text
    assert "REP O RT" not in text
    assert "Gener a t ed" not in text
    assert "Pa g e" not in text


def test_every_card_pill_and_title_share_the_left_text_edge(tmp_path):
    fitz = pytest.importorskip("fitz")
    document = fitz.open(_render_fixture(tmp_path))
    page = document[0]
    pills = _pill_rects(page)
    titles = [
        span for span in _spans(page, size=9.5)
        if not span["text"].strip().startswith(("ISSUES", "AI SUGGESTIONS"))
    ]
    document.close()

    assert len(pills) == 5
    assert len(titles) == 6
    pill_lefts = [pill.x0 for pill in pills]
    assert max(pill_lefts) - min(pill_lefts) <= 1.0
    # Every 9.5 pt card title (issues and the AI suggestion) starts on the pill edge.
    for title in titles:
        assert abs(title["bbox"][0] - pill_lefts[0]) <= 1.0, title["text"]


def test_the_check_count_stays_inside_the_verdict_box_padding(tmp_path):
    fitz = pytest.importorskip("fitz")
    document = fitz.open(_render_fixture(tmp_path))
    page = document[0]
    box = next(
        drawing["rect"] for drawing in page.get_drawings()
        if abs(drawing["rect"].width - _mm(180)) <= 1.0
        and abs(drawing["rect"].height - _mm(19)) <= 1.0
    )
    number = next(
        span for span in _spans(page, size=12.5, text="4")
        if span["bbox"][1] < _mm(80)
    )
    label = next(
        span for span in _spans(page, size=7.0, text="CHECK")
        if span["bbox"][1] < _mm(80)
    )
    document.close()

    padding = _mm(8)
    assert abs(label["bbox"][2] - number["bbox"][2]) <= 0.6
    assert number["bbox"][2] <= box.x1 - padding + 0.6
    assert number["bbox"][2] >= box.x1 - padding - 1.0


def _stress_report(count: int = 12) -> dict:
    data = _fixture()
    report = copy.deepcopy(data["full_report_json"])
    base_items = report["artifacts"]["findings"]["items"]
    items = []
    check_ids = ["spelling_catalog", "watermark", "hard_clipping", "loudness_range", "resolution"]
    for index in range(count):
        item = copy.deepcopy(base_items[index % len(base_items)])
        item["check_id"] = check_ids[index % len(check_ids)]
        item["title"] = f"Stress issue {index + 1}"
        item["description"] = (
            f"Stress description {index + 1}: a measured issue with enough words to "
            "exercise wrapping in the card."
        )
        item["timestamp_start"] = float(index * 2)
        item["timestamp_end"] = float(index * 2 + 1)
        items.append(item)
    report["artifacts"]["findings"]["items"] = items
    return report


def test_twelve_issues_paginate_without_an_orphan_heading_or_split_card(tmp_path):
    fitz = pytest.importorskip("fitz")
    sections = export_pdf.build_pdf_sections(
        _stress_report(12), filename="stress.mp4", created_at="2026-11-23T03:04:00Z",
        status="degraded",
    )
    out = tmp_path / "stress.pdf"
    export_pdf.render_pdf(sections, out)
    document = fitz.open(out)
    assert len(document) >= 2

    total_pills = 0
    for page in document:
        pills = _pill_rects(page)
        total_pills += len(pills)
        titles = [
            span for span in _spans(page, size=9.5)
            if span["text"].strip().startswith("Stress issue")
        ]
        for pill in pills:
            nearby = [
                title for title in titles
                if pill.y1 - 1 <= title["bbox"][1] <= pill.y1 + _mm(12)
            ]
            assert nearby, "a card pill has no title on its page"

    assert total_pills == 12

    heading_page = None
    heading_rect = None
    for page in document:
        found = page.search_for("ISSUES (12)")
        if found:
            heading_page, heading_rect = page, found[0]
            break
    assert heading_page is not None
    assert any(
        pill.y0 > heading_rect.y1
        for pill in _pill_rects(heading_page)
    ), "the ISSUES heading is orphaned at the bottom of the page"

    ai_page = None
    ai_rect = None
    for page in document:
        found = page.search_for("AI SUGGESTIONS (1)")
        if found:
            ai_page, ai_rect = page, found[0]
            break
    assert ai_page is not None
    below = [
        span for span in _spans(ai_page)
        if span["bbox"][1] > ai_rect.y1 and span["text"].strip()
    ]
    assert below, "the AI SUGGESTIONS heading is orphaned"
    document.close()


def test_a_typical_report_with_two_suggestions_is_one_page(tmp_path):
    fitz = pytest.importorskip("fitz")
    sections = _sections()
    ai = next(section for section in sections if section["kind"] == "ai_suggestions")
    ai["items"] = [
        *ai["items"],
        {
            **ai["items"][0],
            "id": "ai-brand-2",
            "agent": "brand",
            "title": "Logo sits too close to the safe area",
            "evidence": "The logo edge is close to the platform safe area at 00:12.",
            "timestamp_start_sec": 12.0,
            "timestamp_end_sec": 20.0,
            "also_flagged_by": [],
        },
    ]
    assert sum(len(section.get("issues") or []) for section in sections if section["kind"] == "issues") == 5
    out = tmp_path / "typical.pdf"
    export_pdf.render_pdf(sections, out)
    document = fitz.open(out)
    assert len(document) == 1
    document.close()


# RUN 7b — geometry guards -------------------------------------------------
# Every filled box must contain the text that starts in it. The degraded banner
# used to reserve less height than its body actually used, so the last line
# crossed the bottom border on the real jade_roller report.

TWO_LINE_SENTENCE = (
    "Some checks did not finish, so this report may be incomplete. Not run: "
    "Sustained soft focus. Sustained soft focus: sustained_soft could not run: "
    "the sharpness measurement has no value (resolution too low to rate (576 px wide))."
)

FOUR_LINE_SENTENCE = (
    "Some checks did not finish, so this report may be incomplete. Not run: "
    "Sustained soft focus, Loudness range, Hard clipping. "
    + "Sustained soft focus: the sharpness measurement has no value because the "
      "resolution is too low to rate (576 px wide) and the checker needs a sharper frame. " * 2
).strip()


def _filled_rects(page):
    return [drawing["rect"] for drawing in page.get_drawings() if drawing.get("fill")]


def _text_lines(page):
    out = []
    for block in page.get_text("dict")["blocks"]:
        for line in block.get("lines", []):
            text = "".join(span["text"] for span in line.get("spans", [])).strip()
            if text:
                out.append((text, line["bbox"]))
    return out


def _starts_inside(bbox, rect, tolerance: float = 0.5) -> bool:
    x0, y0 = bbox[0], bbox[1]
    return (
        rect.x0 - tolerance <= x0 <= rect.x1 + tolerance
        and rect.y0 - tolerance <= y0 <= rect.y1 + tolerance
    )


def _containment_problems(path: Path):
    fitz = pytest.importorskip("fitz")
    document = fitz.open(path)
    problems = []
    for page_number, page in enumerate(document, start=1):
        rects = _filled_rects(page)
        for text, bbox in _text_lines(page):
            for rect in rects:
                if not _starts_inside(bbox, rect):
                    continue
                if bbox[3] > rect.y1 + 0.5 or bbox[2] > rect.x1 + 0.5:
                    problems.append((page_number, text, bbox, rect))
    document.close()
    return problems


def _render_banner(tmp_path: Path, tag: str, sentence: str, names=(), reasons=()) -> Path:
    sections = [
        {
            "kind": "title",
            "label": "QUALITY REVIEW",
            "title": "banner.mp4",
            "analysed": "Analysed 2026-11-23 08:34 (Sri Lanka time)",
        },
        {"kind": "result", "label": "Incomplete review", "fix": 0, "check": 0},
        {
            "kind": "degraded",
            "heading": "Some checks could not run",
            "sentence": sentence,
            "check_names": list(names),
            "check_reasons": list(reasons),
        },
        {"kind": "issues", "heading": "ISSUES (0)", "issues": []},
    ]
    out = tmp_path / f"banner-{tag}.pdf"
    export_pdf.render_pdf(sections, out)
    return out


def _banner_and_result_rects(page):
    wide = [rect for rect in _filled_rects(page) if abs(rect.width - _mm(180)) <= 1.0]
    ordered = sorted(wide, key=lambda rect: rect.y0)
    assert len(ordered) >= 2
    return ordered[0], ordered[1]


def test_every_filled_box_contains_its_text_on_every_page(tmp_path):
    fitz = pytest.importorskip("fitz")
    fixture_pdf = _render_fixture(tmp_path)
    stress_sections = export_pdf.build_pdf_sections(
        _stress_report(12),
        filename="stress.mp4",
        created_at="2026-11-23T03:04:00Z",
        status="degraded",
    )
    stress_pdf = tmp_path / "stress-boxes.pdf"
    export_pdf.render_pdf(stress_sections, stress_pdf)

    problems = []
    for path in (fixture_pdf, stress_pdf):
        for page_number, text, bbox, rect in _containment_problems(path):
            problems.append((path.name, page_number, text, bbox, rect))
    assert not problems, problems


@pytest.mark.parametrize(
    ("tag", "sentence", "expected_lines"),
    [
        ("one-line", "One check did not run.", 1),
        ("two-line", TWO_LINE_SENTENCE, 2),
        ("four-line", FOUR_LINE_SENTENCE, 4),
    ],
)
def test_degraded_banner_text_stays_inside_its_box(tmp_path, tag, sentence, expected_lines):
    fitz = pytest.importorskip("fitz")
    path = _render_banner(tmp_path, tag, sentence)
    document = fitz.open(path)
    page = document[0]
    result_rect, banner = _banner_and_result_rects(page)
    body = [
        (text, bbox) for text, bbox in _text_lines(page)
        if text != "Some checks could not run" and _starts_inside(bbox, banner)
    ]
    document.close()

    assert len(body) == expected_lines, body
    for text, bbox in body:
        assert bbox[3] <= banner.y1 + 0.5, (text, bbox, banner)
        assert bbox[2] <= banner.x1 + 0.5, (text, bbox, banner)

    document = fitz.open(path)
    page = document[0]
    issues = page.search_for("ISSUES (0)")
    assert issues, "the ISSUES heading is missing"
    gap_between_sections = banner.y0 - result_rect.y1
    gap_above_issues = issues[0].y0 - banner.y1
    document.close()
    assert gap_above_issues + 0.5 >= gap_between_sections, (
        gap_between_sections, gap_above_issues
    )


def test_degraded_banner_with_three_failed_checks_names_them_and_stays_inside(tmp_path):
    fitz = pytest.importorskip("fitz")
    names = ["Sustained soft focus", "Loudness range", "Hard clipping"]
    path = _render_banner(
        tmp_path,
        "three-checks",
        "Some checks did not run, so this report may be incomplete.",
        names=names,
    )
    text = _text_of(path)
    for name in names:
        assert name in text

    document = fitz.open(path)
    page = document[0]
    result_rect, banner = _banner_and_result_rects(page)
    body = [
        (line, bbox) for line, bbox in _text_lines(page)
        if line != "Some checks could not run" and _starts_inside(bbox, banner)
    ]
    issues = page.search_for("ISSUES (0)")
    assert issues
    gap_between_sections = banner.y0 - result_rect.y1
    gap_above_issues = issues[0].y0 - banner.y1
    document.close()

    assert body
    for line, bbox in body:
        assert bbox[3] <= banner.y1 + 0.5, (line, bbox, banner)
    assert gap_above_issues + 0.5 >= gap_between_sections, (
        gap_between_sections, gap_above_issues
    )
