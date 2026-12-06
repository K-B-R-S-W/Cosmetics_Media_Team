"""P5 TEXT Part 2 STEP 4 — overlay tracking and the text checks (no Gemini calls).

Every case the prompt lists: one track from similar readings, a single sighting that
never fires, the spelling matcher (brand/term, exact/variant/suffix/fuzzy/common
word), the normalisation steps, phone and URL normalisation (including wa.me),
watermark corners, checks that are disabled while their input is empty, and OCR
issues going through the issue gate as QCIssue.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from preprocessor import qc_checks
from preprocessor.issue_gate import assemble_issues, approved_issues

BRAND_TEST = "Garnier\nFlawless\nLa Roche-Posay\nEstée Lauder\ne.l.f.\nSK-II\nDr. Jart+\nDr. Althea\nAHC\n"
TERM_TEST = "Rosehip\nFirming\nBrighten | Brightens\nFragrance Free\nHydration\nExfoliate\n"
CONTACTS = {
    "websites": ["cosmetics.lk"],
    "phones": ["0112818191", "0766268658"],
    "watermark_names": ["capcut", "tiktok", "inshot", "kinemaster", "vn", "canva", "created with"],
}


@pytest.fixture()
def config(tmp_path):
    brand = tmp_path / "brand.txt"
    term = tmp_path / "term.txt"
    brand.write_text(BRAND_TEST, encoding="utf-8")
    term.write_text(TERM_TEST, encoding="utf-8")
    data = json.loads(json.dumps(qc_checks.load_thresholds()))
    data["catalogues"] = {"brand": str(brand), "term": str(term)}
    data["allowed_contacts"] = dict(CONTACTS)
    return data


def text(raw, ts=2.0, span=2.0, box=(0.4, 0.2, 0.5, 0.8), clipped=False, frame=0,
         kind="overlay"):
    return {"raw_text": raw, "box_2d": list(box), "language": "en",
            "legibility": "clear", "clipped_by_edge": clipped,
            "text_kind": kind,
            "timestamp_sec": ts, "span_sec": span, "frame_index": frame}


def facts(texts=(), watermarks=()):
    return {"status": "measured", "texts": list(texts), "watermarks": list(watermarks),
            "frames": [{"index": 0, "timestamp_sec": 0.0, "span_sec": 2.0}]}


def twice(raw, **kwargs):
    """The same reading in two kept frames (a persistent track)."""
    return [text(raw, 2.0, 2.0, frame=0, **kwargs),
            text(raw, 4.0, 2.0, frame=1, **kwargs)]


def run(check, fact_payload, config, artifacts=None):
    context = qc_checks._Context(
        "no.mp4", {"ocr": fact_payload, **(artifacts or {})}, config,
    )
    return check(context)


# --------------------------------------------------------------------------- #
# overlay tracking
# --------------------------------------------------------------------------- #
def test_similar_readings_in_one_place_are_one_track_with_the_common_reading(config):
    fact_payload = facts([
        text("Garnnier", 2.0, 2.0, frame=0),
        text("Garnnler", 2.5, 2.0, frame=1),
        text("Garnnier", 3.0, 2.0, frame=2),
    ])

    context = qc_checks._Context("no.mp4", {"ocr": fact_payload}, config)
    tracks = context.overlays("texts")

    assert len(tracks) == 1
    assert tracks[0]["dominant"] == "Garnnier"          # the most common exact reading
    assert [o["raw_text"] for o in tracks[0]["observations"]] == [
        "Garnnier", "Garnnler", "Garnnier",
    ]                                                    # every original kept
    assert tracks[0]["frame_count"] == 3
    assert tracks[0]["persistent"] is True


def test_a_single_sighting_is_never_a_track_that_fires(config):
    one = facts([text("Garnnier", 2.0, 0.5)])

    assert run(qc_checks.check_spelling_catalog, one, config) == []


def test_readings_far_apart_in_time_are_separate_tracks(config):
    fact_payload = facts([
        text("Garnnier", 2.0, 0.5, frame=0),
        text("Garnnier", 20.0, 0.5, frame=1),
    ])

    context = qc_checks._Context("no.mp4", {"ocr": fact_payload}, config)

    assert len(context.overlays("texts")) == 2



# --------------------------------------------------------------------------- #
# the spelling matcher (one matcher, two catalogues)
# --------------------------------------------------------------------------- #
def test_a_brand_misspelling_fires_must_fix(config):
    issues = run(qc_checks.check_spelling_catalog, facts(twice("Garnnier")), config)

    assert len(issues) == 1
    issue = issues[0]
    assert issue.check_id == "spelling_catalog"
    assert issue.severity == "MUST_FIX"
    assert issue.description == (
        'Text "Garnnier" at 2.0 s looks like a misspelling of "Garnier".'
    )
    values = issue.evidence["values"]
    assert values["raw_text"] == "Garnnier"
    assert values["dominant_reading"] == "Garnnier"
    assert values["matched_entry"] == "Garnier"
    assert values["catalogue"] == "brand"
    assert values["distance"] == 1


def test_a_ten_letter_entry_allows_distance_two(config):
    issues = run(qc_checks.check_spelling_catalog, facts(twice("Estee Laudxr")), config)
    assert [issue.evidence["values"]["distance"] for issue in issues] == [1]
    assert issues[0].evidence["values"]["matched_entry"] == "Estée Lauder"

    issues2 = run(qc_checks.check_spelling_catalog, facts(twice("Estee Lxudxr")), config)
    assert [issue.evidence["values"]["distance"] for issue in issues2] == [2]
    assert issues2[0].evidence["values"]["matched_entry"] == "Estée Lauder"

    assert run(qc_checks.check_spelling_catalog, facts(twice("Flfwlass")), config) == []


def test_a_term_misspelling_fires_recommended_even_though_the_entry_is_english(config):
    issues = run(qc_checks.check_spelling_catalog, facts(twice("Roship")), config)

    assert len(issues) == 1
    assert issues[0].severity == "RECOMMENDED"
    assert issues[0].title == "Ingredient or product term misspelled"
    assert issues[0].evidence["values"]["catalogue"] == "term"
    assert issues[0].evidence["values"]["matched_entry"] == "Rosehip"


@pytest.mark.parametrize("reading", [
    "La Roche Posay",   # hyphen removed
    "Estee Lauder",     # accents removed
    "ELF",              # periods removed
    "SK II",            # hyphen removed
    "Dr.Althea",        # no space
    "Brightens",        # a valid inflection of Brighten
    "Fragrance-Free",   # hyphen vs space
    "Forming",          # a real English word near the term Firming
])
def test_these_readings_never_fire(config, reading):
    assert run(qc_checks.check_spelling_catalog, facts(twice(reading)), config) == []


def test_a_short_entry_is_never_fuzzy_matched(config):
    # AHC has 3 letters (exact only); a near miss must not fire.
    assert run(qc_checks.check_spelling_catalog, facts(twice("Ahx")), config) == []
    assert qc_checks.fuzzy_limit(4) == 0
    assert qc_checks.fuzzy_limit(5) == 1
    assert qc_checks.fuzzy_limit(6) == 1
    assert qc_checks.fuzzy_limit(10) == 2


def test_a_plural_entry_accepts_the_singular_on_screen(config):
    """camera movement showed "Bright ceramide" vs the entry "Ceramides": no issue."""
    term = Path(config["catalogues"]["term"])
    term.write_text(TERM_TEST + "Ceramides\n", encoding="utf-8")

    assert run(qc_checks.check_spelling_catalog, facts(twice("Bright ceramide")), config) == []


def test_a_listed_variant_is_accepted(tmp_path):
    brand = tmp_path / "brand.txt"
    term = tmp_path / "term.txt"
    brand.write_text("Some Brand | Some Brand Co\n", encoding="utf-8")
    term.write_text("", encoding="utf-8")
    data = json.loads(json.dumps(qc_checks.load_thresholds()))
    data["catalogues"] = {"brand": str(brand), "term": str(term)}
    data["allowed_contacts"] = dict(CONTACTS)

    assert run(qc_checks.check_spelling_catalog, facts(twice("Some Brand Co")), data) == []


# --------------------------------------------------------------------------- #
# the normalisation steps, one by one
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize(("raw", "expected"), [
    ("Estée", "estee"),                    # 1 accents removed
    ("LA ROCHE", "la roche"),              # 2 lowercased
    ("La Roche-Posay", "la roche posay"),  # 3 hyphen -> space
    ("e.l.f.", "elf"),                     # 4 periods removed
    ("L'Oréal", "loreal"),                 # 4 apostrophe removed + 1 accents
    ("Dr. Jart+", "dr jart"),              # 5 other punctuation -> space
    ("  SK   II  ", "sk ii"),              # 6 whitespace collapsed and trimmed
])
def test_normalisation_steps(raw, expected):
    assert qc_checks.normalise_for_match(raw) == expected



# --------------------------------------------------------------------------- #
# contacts
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize(("shown", "kind", "expected"), [
    ("wa.me/94766268658", "phone", []),                    # allowed number
    ("wa.me/94771234567", "phone", ["contact_mismatch"]),  # not allowed
    ("+94 76 626 8658", "phone", []),                      # allowed, +94 form
    ("011 2 81 81 91", "phone", []),                       # allowed, spaced
    ("0771234567", "phone", ["contact_mismatch"]),
    ("cosmetics.lk", "website", []),
    ("evil.example.com", "website", ["contact_mismatch"]),
    ("https://www.cosmetics.lk/shop", "website", []),
])
def test_contacts(config, shown, kind, expected):
    issues = run(qc_checks.check_contact_mismatch, facts(twice(shown)), config)

    assert [issue.check_id for issue in issues] == expected
    if issues:
        assert issues[0].evidence["values"]["kind"] == kind


def test_a_whatsapp_url_is_compared_as_a_phone_not_a_website(config):
    issues = run(qc_checks.check_contact_mismatch, facts(twice("wa.me/94771234567")), config)

    values = issues[0].evidence["values"]
    assert values["kind"] == "phone"
    assert values["value"] == "0771234567"
    assert "phone" in issues[0].description


# --------------------------------------------------------------------------- #
# watermark corners
# --------------------------------------------------------------------------- #
def mark(name, box, ts=2.0, frame=0, span=2.0):
    return {"name": name, "box_2d": list(box), "timestamp_sec": ts,
            "span_sec": span, "frame_index": frame}


def test_a_watermark_in_a_corner_fires_with_its_corner(config):
    marks = [mark("CapCut", (0.9, 0.75, 0.97, 0.98), 2.0, 0),
             mark("CapCut", (0.9, 0.75, 0.97, 0.98), 4.0, 1)]

    issues = run(qc_checks.check_watermark, facts([], marks), config)

    assert len(issues) == 1
    assert issues[0].severity == "MUST_FIX"
    values = issues[0].evidence["values"]
    assert values["watermark_name"] == "capcut"
    assert values["corners"] == ["bottom-right"]
    assert "(corners: bottom-right)" in issues[0].description


def test_a_centred_watermark_reports_the_corner_it_is_in(config):
    marks = [mark("CapCut", (0.4, 0.3, 0.5, 0.6), 2.0, 0),
             mark("CapCut", (0.4, 0.3, 0.5, 0.6), 4.0, 1)]

    issues = run(qc_checks.check_watermark, facts([], marks), config)

    assert issues[0].evidence["values"]["corners"] == ["middle-centre"]


def test_bouncing_watermark_across_three_corners_emits_one_issue(config):
    marks = [
        mark("TikTok", (0.02, 0.02, 0.08, 0.22), 1.0, 0, span=1.0),
        mark("TikTok", (0.02, 0.02, 0.08, 0.22), 2.0, 1, span=1.0),
        mark("TikTok", (0.90, 0.75, 0.97, 0.98), 3.5, 2, span=1.0),
        mark("TikTok", (0.90, 0.75, 0.97, 0.98), 4.5, 3, span=1.0),
    ]
    texts = [
        text("TikTok", 10.0, 1.0, box=(0.02, 0.75, 0.08, 0.98), frame=4),
        text("TikTok", 11.0, 1.0, box=(0.02, 0.75, 0.08, 0.98), frame=5),
    ]
    issues = run(qc_checks.check_watermark, facts(texts, marks), config)
    assert len(issues) == 1
    assert issues[0].severity == "MUST_FIX"
    v = issues[0].evidence["values"]
    assert v["watermark_name"] == "tiktok"
    assert v["corners"] == ["bottom-right", "top-left", "top-right"]
    assert v["sources"] == ["text", "watermark"]
    assert v["start_sec"] == 1.0
    assert v["end_sec"] == 12.0
    assert len(v["ranges"]) == 2
    assert "(corners: bottom-right, top-left, top-right)" in issues[0].description


def test_two_different_watermarks_emit_two_issues(config):
    marks = [
        mark("TikTok", (0.02, 0.02, 0.08, 0.22), 1.0, 0, span=1.0),
        mark("TikTok", (0.02, 0.02, 0.08, 0.22), 2.0, 1, span=1.0),
        mark("CapCut", (0.90, 0.75, 0.97, 0.98), 4.0, 2, span=1.0),
        mark("CapCut", (0.90, 0.75, 0.97, 0.98), 5.0, 3, span=1.0),
    ]
    issues = run(qc_checks.check_watermark, facts([], marks), config)
    assert len(issues) == 2
    assert {i.evidence["values"]["watermark_name"] for i in issues} == {"tiktok", "capcut"}


def test_a_single_watermark_sighting_never_fires(config):
    marks = [mark("CapCut", (0.9, 0.75, 0.97, 0.98), 2.0, 0)]

    assert run(qc_checks.check_watermark, facts([], marks), config) == []


def test_an_unconfigured_name_is_not_a_watermark(config):
    marks = [mark("Premiere", (0.9, 0.75, 0.97, 0.98), 2.0, 0),
             mark("Premiere", (0.9, 0.75, 0.97, 0.98), 4.0, 1)]

    assert run(qc_checks.check_watermark, facts([], marks), config) == []


# --------------------------------------------------------------------------- #
# text cutoff and transitions
# --------------------------------------------------------------------------- #
def test_text_at_the_edge_fires_and_text_inside_does_not(config):
    edge = facts(twice("SALE NOW", box=(0.4, 0.95, 0.5, 1.0), clipped=True))
    inside = facts(twice("SALE NOW", box=(0.4, 0.2, 0.5, 0.8), clipped=True))

    assert len(run(qc_checks.check_text_cutoff, edge, config)) == 1
    assert run(qc_checks.check_text_cutoff, inside, config) == []


def test_a_transition_window_excludes_the_cutoff(config):
    edge = facts(twice("SALE NOW", box=(0.4, 0.95, 0.5, 1.0), clipped=True))
    artifacts = {"events": {"video_events": [
        {"event_type": "editorial_transition", "start_sec": 1.0, "end_sec": 6.0},
    ]}}

    assert run(qc_checks.check_text_cutoff, edge, config, artifacts) == []


def test_a_single_cutoff_sighting_never_fires(config):
    one = facts([text("SALE NOW", 2.0, 0.5, box=(0.4, 0.95, 0.5, 1.0), clipped=True)])

    assert run(qc_checks.check_text_cutoff, one, config) == []


def test_text_cutoff_is_check_merges_split_tracks_and_skips_watermarks(config):
    # Cropped lower-third persisting 0-2 s -> 1 CHECK (RECOMMENDED)
    lower_third = facts([
        text("FREE DELIVERY", 0.0, 1.0, box=(0.88, 0.0, 0.96, 0.60), clipped=True, frame=0),
        text("FREE DELIVERY", 1.0, 1.0, box=(0.88, 0.0, 0.96, 0.60), clipped=True, frame=1),
    ])
    issues = run(qc_checks.check_text_cutoff, lower_third, config)
    assert len(issues) == 1
    assert issues[0].severity == "RECOMMENDED"

    # Same text split into 2 tracks (different boxes, gap <= 1.0 s) -> 1 merged issue
    split_tracks = facts([
        text("FREE DELIVERY", 0.0, 1.0, box=(0.88, 0.005, 0.96, 0.55), clipped=True, frame=0),
        text("FREE DELIVERY", 1.0, 1.0, box=(0.88, 0.005, 0.96, 0.55), clipped=True, frame=1),
        text("FREE DELIVERY", 2.5, 1.0, box=(0.10, 0.95, 0.18, 1.0), clipped=True, frame=2),
        text("FREE DELIVERY", 3.5, 1.0, box=(0.10, 0.95, 0.18, 1.0), clipped=True, frame=3),
    ])
    merged = run(qc_checks.check_text_cutoff, split_tracks, config)
    assert len(merged) == 1
    assert merged[0].severity == "RECOMMENDED"
    v = merged[0].evidence["values"]
    assert v["distance_from_edge"] == 0.0
    assert len(v["corners"]) == 2
    assert merged[0].timestamp_start == 0.0
    assert merged[0].timestamp_end == 4.5

    # Clipped "TikTok" track is skipped (handled by watermark check)
    clipped_wm = facts([
        text("TikTok", 2.0, 1.0, box=(0.02, 0.0, 0.08, 0.18), clipped=True, frame=0),
        text("TikTok", 3.0, 1.0, box=(0.02, 0.0, 0.08, 0.18), clipped=True, frame=1),
    ])
    assert run(qc_checks.check_text_cutoff, clipped_wm, config) == []


# --------------------------------------------------------------------------- #
# non-Latin text is ignored by every check
# --------------------------------------------------------------------------- #
def test_sinhala_text_is_ignored(config):
    sinhala = facts(twice("\u0dc3\u0dd2\u0d82\u0dc4\u0dbd \u0db4\u0daf"))

    assert run(qc_checks.check_spelling_catalog, sinhala, config) == []
    assert run(qc_checks.check_contact_mismatch, sinhala, config) == []
    assert run(qc_checks.check_text_cutoff, sinhala, config) == []


# --------------------------------------------------------------------------- #
# disabled while the input is empty
# --------------------------------------------------------------------------- #
def test_no_ocr_facts_makes_every_text_check_unavailable(config):
    for check in (qc_checks.check_text_cutoff, qc_checks.check_spelling_catalog,
                  qc_checks.check_contact_mismatch, qc_checks.check_watermark):
        with pytest.raises(qc_checks.CheckUnavailable):
            run(check, {}, config)


def test_empty_catalogues_disable_the_spelling_check(tmp_path, config):
    empty = {**config, "catalogues": {"brand": str(tmp_path / "none.txt"),
                                      "term": str(tmp_path / "none.txt")}}

    with pytest.raises(qc_checks.CheckUnavailable):
        run(qc_checks.check_spelling_catalog, facts(twice("Garnnier")), empty)


def test_empty_contacts_disable_the_contact_and_watermark_checks(config):
    empty = {**config, "allowed_contacts": {}}

    with pytest.raises(qc_checks.CheckUnavailable):
        run(qc_checks.check_contact_mismatch, facts(twice("0771234567")), empty)
    with pytest.raises(qc_checks.CheckUnavailable):
        run(qc_checks.check_watermark, facts(), empty)


# --------------------------------------------------------------------------- #
# overlay vs scene text (P5 TEXT Part 2 STEP 2)
# --------------------------------------------------------------------------- #
def test_scene_text_cut_by_an_edge_does_not_fire(config):
    scene = facts(twice("LANKA (PVT) LTD.", box=(0.4, 0.95, 0.5, 1.0), clipped=True,
                        kind="scene"))

    assert run(qc_checks.check_text_cutoff, scene, config) == []


def test_scene_text_on_a_product_box_does_not_fire_the_spelling_check(config):
    scene = facts(twice("FLFWLASS", kind="scene"))

    assert run(qc_checks.check_spelling_catalog, scene, config) == []


def test_overlay_text_still_fires_the_spelling_check(config):
    overlay = facts(twice("Flawlass", kind="overlay"))

    issues = run(qc_checks.check_spelling_catalog, overlay, config)

    assert [issue.evidence["values"]["matched_entry"] for issue in issues] == ["Flawless"]


def test_an_overlay_labelled_scene_is_a_miss(config):
    """The comparison counts this as a miss: the model said scene, so no issue."""
    mislabelled = facts(twice("Flfwlass", kind="scene"))

    assert run(qc_checks.check_spelling_catalog, mislabelled, config) == []


def test_scene_text_is_kept_in_the_facts_as_evidence(config):
    scene = facts(twice("LANKA (PVT) LTD.", kind="scene"))

    context = qc_checks._Context("no.mp4", {"ocr": scene}, config)

    assert context.overlays("texts") == []  # filtered before tracking
    assert scene["texts"][0]["text_kind"] == "scene"


# --------------------------------------------------------------------------- #
# the boundary: OCR issues are QCIssue and survive a JSON round-trip
# --------------------------------------------------------------------------- #
def test_ocr_issues_are_qcissue_through_the_gate_and_survive_json(config):
    candidates = run(qc_checks.check_spelling_catalog, facts(twice("Garnnier")), config)

    assert all(isinstance(candidate, qc_checks.QCIssue) for candidate in candidates)

    gate = assemble_issues(candidates, config, stage="test_text_checks")
    assert gate["dropped_count"] == 0
    saved = gate["issues"]
    assert saved[0]["source"] == qc_checks.QC_SOURCE

    reloaded = json.loads(json.dumps({"findings": {"items": saved}}))

    assert approved_issues(reloaded, config) == saved

    one = facts([text("SALE NOW", 2.0, 0.5, box=(0.4, 0.95, 0.5, 1.0), clipped=True)])

    assert run(qc_checks.check_text_cutoff, one, config) == []
