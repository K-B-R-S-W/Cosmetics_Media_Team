from __future__ import annotations

import json
from pathlib import Path

import pytest

from preprocessor import qc_checks

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures" / "qc"


def _load_fixture(name: str) -> dict:
    return json.loads((FIXTURES_DIR / name).read_text(encoding="utf-8"))


def _run_fixture(fixture: dict) -> list[qc_checks.QCIssue]:
    config = qc_checks.load_thresholds()
    artifacts = {
        "ocr": fixture["ocr"],
        "preprocessor": {"duration_sec": fixture.get("duration_sec", 20.0)},
    }
    context = qc_checks._Context("fixture.mp4", artifacts, config)
    issues: list[qc_checks.QCIssue] = []
    for check_id in fixture.get("checks") or ("spelling_catalog", "contact_mismatch", "text_cutoff", "watermark"):
        fn = qc_checks.CHECK_FUNCTIONS[check_id]
        issues.extend(fn(context))
    return issues


def test_animated_in_fragment_and_equal_tie_resolve_to_complete_reading():
    fixture = _load_fixture("animated_in_niacinamide.json")
    tracks = qc_checks.build_overlays(fixture["ocr"], "texts")
    assert len(tracks) == 2
    assert tracks[0]["dominant"] == "Niacinamide 10%"
    assert tracks[1]["dominant"] == "Niacinamide 10%"
    assert _run_fixture(fixture) == []


def test_end_card_cosmetics_lk_texts_produce_no_brand_finding():
    fixture = _load_fixture("end_card_cosmetics_lk.json")
    assert _run_fixture(fixture) == []


def test_tagline_short_mid_video_produces_no_finding():
    fixture = _load_fixture("tagline_short_mid_video.json")
    assert _run_fixture(fixture) == []


def test_common_english_words_produce_no_brand_or_term_finding():
    fixture = _load_fixture("common_english_words.json")
    assert _run_fixture(fixture) == []


def test_real_misspellings_are_caught_with_catalogue_severity_and_titles():
    fixture = _load_fixture("real_misspellings.json")
    issues = _run_fixture(fixture)
    by_entry = {issue.evidence["values"]["matched_entry"]: issue for issue in issues}

    assert set(by_entry) == {"Simple", "Niacinamide", "Cosmetics.lk", "Intimate"}

    assert by_entry["Simple"].severity == "MUST_FIX"
    assert by_entry["Simple"].title == "Brand name misspelled"

    assert by_entry["Niacinamide"].severity == "RECOMMENDED"
    assert by_entry["Niacinamide"].title == "Ingredient or product term misspelled"

    assert by_entry["Cosmetics.lk"].severity == "MUST_FIX"
    assert by_entry["Cosmetics.lk"].title == "Brand name misspelled"

    assert by_entry["Intimate"].severity == "MUST_FIX"
    assert by_entry["Intimate"].title == "Brand name misspelled"


def test_phones_allowed_pass_and_unknown_is_recommended():
    fixture = _load_fixture("phones_allowed_and_unknown.json")
    issues = _run_fixture(fixture)

    assert len(issues) == 1
    issue = issues[0]
    assert issue.check_id == "contact_mismatch"
    assert issue.severity == "RECOMMENDED"
    assert issue.evidence["values"]["value"] == "0719998888"
    assert "Phone number not in the approved list" in issue.description


def test_illegible_and_partial_only_readings_are_never_must_fix():
    fixture = _load_fixture("illegible_and_partial_only.json")
    issues = _run_fixture(fixture)

    assert len(issues) >= 1
    assert all(issue.severity == "RECOMMENDED" for issue in issues)
    assert all("could not confirm the full text" in issue.description.lower() for issue in issues)


def test_genuinely_clipped_overlay_still_raises_text_cutoff():
    fixture = _load_fixture("clipped_overlay.json")
    issues = _run_fixture(fixture)

    assert len(issues) == 1
    assert issues[0].check_id == "text_cutoff"
    assert issues[0].severity == "RECOMMENDED"


@pytest.mark.parametrize(
    "raw_text,catalogue,expected_title,expected_severity",
    [
        ("Simpel", "brand", "Brand name misspelled", "MUST_FIX"),
        ("Niaciamide 10%", "term", "Ingredient or product term misspelled", "RECOMMENDED"),
    ],
)
def test_catalogue_titles_and_severities(raw_text, catalogue, expected_title, expected_severity):
    config = qc_checks.load_thresholds()
    ocr = {
        "status": "measured",
        "frames": [
            {"index": 1, "timestamp_sec": 1.0, "span_sec": 0.5},
            {"index": 2, "timestamp_sec": 1.5, "span_sec": 0.5},
        ],
        "texts": [
            {
                "raw_text": raw_text,
                "box_2d": [0.4, 0.2, 0.5, 0.8],
                "language": "en",
                "legibility": "clear",
                "clipped_by_edge": False,
                "edge_contact": False,
                "text_kind": "overlay",
                "timestamp_sec": 1.0,
                "span_sec": 0.5,
                "frame_index": 1,
            },
            {
                "raw_text": raw_text,
                "box_2d": [0.4, 0.2, 0.5, 0.8],
                "language": "en",
                "legibility": "clear",
                "clipped_by_edge": False,
                "edge_contact": False,
                "text_kind": "overlay",
                "timestamp_sec": 1.5,
                "span_sec": 0.5,
                "frame_index": 2,
            },
        ],
        "watermarks": [],
    }
    ctx = qc_checks._Context("fixture.mp4", {"ocr": ocr}, config)
    issues = qc_checks.check_spelling_catalog(ctx)
    assert len(issues) == 1
    assert issues[0].evidence["values"]["catalogue"] == catalogue
    assert issues[0].title == expected_title
    assert issues[0].severity == expected_severity


@pytest.mark.parametrize("shown", [
    "0772561579",
    "077 256 1579",
    "077-256-1579",
    "+94 77 256 1579",
    "+94772561579",
    "wa.me/94772561579",
])
def test_new_allowed_phone_formats_pass(shown):
    config = qc_checks.load_thresholds()
    ocr = {
        "status": "measured",
        "frames": [
            {"index": 1, "timestamp_sec": 1.0, "span_sec": 0.5},
            {"index": 2, "timestamp_sec": 1.5, "span_sec": 0.5},
        ],
        "texts": [
            {
                "raw_text": shown,
                "box_2d": [0.4, 0.2, 0.5, 0.8],
                "language": "en",
                "legibility": "clear",
                "clipped_by_edge": False,
                "edge_contact": False,
                "text_kind": "overlay",
                "timestamp_sec": 1.0,
                "span_sec": 0.5,
                "frame_index": 1,
            },
            {
                "raw_text": shown,
                "box_2d": [0.4, 0.2, 0.5, 0.8],
                "language": "en",
                "legibility": "clear",
                "clipped_by_edge": False,
                "edge_contact": False,
                "text_kind": "overlay",
                "timestamp_sec": 1.5,
                "span_sec": 0.5,
                "frame_index": 2,
            },
        ],
        "watermarks": [],
    }
    ctx = qc_checks._Context("fixture.mp4", {"ocr": ocr}, config)
    assert qc_checks.check_contact_mismatch(ctx) == []


def test_five_letter_brand_typos_are_recommended_and_six_plus_stay_fix():
    fixture = _load_fixture("short_brand_typos.json")
    issues = _run_fixture(fixture)
    by_entry = {issue.evidence["values"]["matched_entry"]: issue for issue in issues}

    assert set(by_entry) == {"Acnes", "Cantu", "Simple"}
    assert by_entry["Acnes"].severity == "RECOMMENDED"
    assert by_entry["Cantu"].severity == "RECOMMENDED"
    assert by_entry["Simple"].severity == "MUST_FIX"


def test_hella_slang_is_at_most_check_never_fix():
    config = qc_checks.load_thresholds()
    ocr = {
        "status": "measured",
        "frames": [
            {"index": 1, "timestamp_sec": 1.0, "span_sec": 0.5},
            {"index": 2, "timestamp_sec": 1.5, "span_sec": 0.5},
        ],
        "texts": [
            {
                "raw_text": "hella",
                "box_2d": [0.4, 0.2, 0.5, 0.8],
                "language": "en",
                "legibility": "clear",
                "clipped_by_edge": False,
                "edge_contact": False,
                "text_kind": "overlay",
                "timestamp_sec": 1.0,
                "span_sec": 0.5,
                "frame_index": 1,
            },
            {
                "raw_text": "hella",
                "box_2d": [0.4, 0.2, 0.5, 0.8],
                "language": "en",
                "legibility": "clear",
                "clipped_by_edge": False,
                "edge_contact": False,
                "text_kind": "overlay",
                "timestamp_sec": 1.5,
                "span_sec": 0.5,
                "frame_index": 2,
            },
        ],
        "watermarks": [],
    }
    ctx = qc_checks._Context("fixture.mp4", {"ocr": ocr}, config)
    issues = qc_checks.check_spelling_catalog(ctx)
    assert all(issue.severity != "MUST_FIX" for issue in issues)


def test_two_hundred_english_words_produce_zero_fix_findings():
    config = qc_checks.load_thresholds()
    all_words = sorted(qc_checks.english_words())
    assert len(all_words) >= 100_000
    step = max(1, len(all_words) // 200)
    sample = [w for w in all_words[::step][:200] if len(w) >= 4]
    for required in ("simply", "something", "pimple", "farming", "ceramics"):
        if required not in sample:
            sample.append(required)

    brand, term = qc_checks.load_catalogues(config)
    for word in sample:
        for entry in (*brand, *term):
            matched = qc_checks.match_window(word, entry)
            if matched and matched["kind"] == "fuzzy":
                pytest.fail(f"English word {word!r} fuzzy-matched {entry['entry']!r}")


