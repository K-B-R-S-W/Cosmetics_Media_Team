"""On-screen text accuracy: one card per real problem, for every company."""

from __future__ import annotations

from unittest.mock import patch

import pytest

from preprocessor import qc_checks, sinhala_proofread

BOX = (0.72, 0.11, 0.77, 0.61)
LINE_BOX = (0.72, 0.10, 0.75, 0.89)

COMPANIES = {
    "cosmetics": {"site": "cosmetics.lk", "phone": "0766268658"},
    "supplement-vault": {"site": "supplementvault.lk", "phone": "0744162930"},
}


@pytest.fixture(params=sorted(COMPANIES))
def company(request):
    """The same rules under each company's own contacts."""
    details = COMPANIES[request.param]
    config = qc_checks.load_thresholds()
    config["allowed_contacts"] = {
        **config["allowed_contacts"],
        "websites": [details["site"]],
        "phones": [details["phone"]],
        "own_watermark_texts": [],
    }
    return {**details, "config": config}


def obs(text, ts, box=BOX, *, kind="overlay", legibility="clear"):
    return {
        "raw_text": text, "box_2d": list(box), "language": "en", "legibility": legibility,
        "clipped_by_edge": False, "edge_contact": False, "text_kind": kind,
        "timestamp_sec": ts, "span_sec": 0.5, "frame_index": int(ts * 2),
    }


def ocr(texts):
    return {"status": "measured", "frames": [], "texts": texts, "watermarks": []}


def run(check, texts, config, **artifacts):
    return check(qc_checks._Context("clip.mp4", {"ocr": ocr(texts), **artifacts}, config))


def test_one_wrong_website_read_in_two_shapes_is_one_issue(company):
    texts = [
        obs("supplementworld.lk", 30.0), obs("supplementworld.lk", 30.5),
        obs("supplementworld.lk අපි ඔයාට", 31.0, LINE_BOX),
        obs("supplementworld.lk අපි ඔයාට", 31.5, LINE_BOX),
        obs("supplementworld.lk", 32.0),
    ]
    issues = run(qc_checks.check_contact_mismatch, texts, company["config"])

    assert len(issues) == 1
    assert issues[0].severity == "MUST_FIX"
    assert issues[0].timestamp_start == 30.0
    assert issues[0].timestamp_end >= 32.0
    assert issues[0].evidence["values"]["value"] == "supplementworld.lk"


def test_two_different_wrong_websites_stay_two_issues(company):
    texts = [obs("one.lk", 1.0), obs("one.lk", 1.5), obs("two.lk", 5.0), obs("two.lk", 5.5)]
    assert len(run(qc_checks.check_contact_mismatch, texts, company["config"])) == 2


def test_a_half_faded_www_is_the_same_website(company):
    texts = [
        obs("w.hirutv.lk", 42.0), obs("w.hirutv.lk", 42.5),
        obs("hirutv.lk", 43.0, LINE_BOX), obs("hirutv.lk", 43.5, LINE_BOX),
    ]
    issues = run(qc_checks.check_contact_mismatch, texts, company["config"])
    assert [i.evidence["values"]["value"] for i in issues] == ["hirutv.lk"]
    assert '"hirutv.lk"' in issues[0].description


@pytest.mark.parametrize("cut", ["ww.", "w.", "", 1, 3])
def test_a_cut_off_reading_of_our_own_website_is_not_flagged(company, cut):
    site = company["site"]
    shown = site[cut:] if isinstance(cut, int) else f"{cut}{site}"
    assert run(qc_checks.check_contact_mismatch, [obs(shown, 1.0), obs(shown, 1.5)], company["config"]) == []


def test_a_short_ending_or_an_extended_name_is_still_flagged(company):
    for shown in (company["site"][-5:], f"my{company['site']}"):
        issues = run(qc_checks.check_contact_mismatch, [obs(shown, 1.0), obs(shown, 1.5)], company["config"])
        assert len(issues) == 1, shown


def test_the_same_scene_contact_uses_one_slot_and_never_repeats_a_caption(company):
    big = (0.1, 0.1, 0.3, 0.9)
    scene = [obs("0719998888", t, big, kind="scene") for t in (1.0, 1.5, 2.0, 20.0, 20.5, 21.0)]
    issues = run(qc_checks.check_contact_mismatch, scene, company["config"])
    assert len(issues) == 1
    assert len(issues[0].evidence["values"]["ranges"]) == 2

    both = scene + [obs("0719998888", 30.0), obs("0719998888", 30.5)]
    issues = run(qc_checks.check_contact_mismatch, both, company["config"])
    assert len(issues) == 1
    assert "text_kind" not in issues[0].evidence["values"]


# --------------------------------------------------------------------------- #
# Sinhala text
# --------------------------------------------------------------------------- #
JOINED = "ප්\u200dරශ්න"
APART = "ප්රශ්න"


def flag(line, word, correction, confidence=0.9):
    return {"line": line, "is_misspelled": True, "suspected_word": word,
            "suggested_correction": correction, "reason": "typo", "confidence": confidence}


def proofread(texts, rows, **kwargs):
    prompts = []

    def fake(prompt, **_kw):
        prompts.append(prompt)
        return {"results": rows}

    with patch("preprocessor.sinhala_proofread.call_gemini", side_effect=fake):
        return sinhala_proofread.proofread_sinhala_overlays(ocr(texts), **kwargs), prompts


def test_a_joined_letter_keeps_its_joiner_and_a_stray_one_goes():
    assert qc_checks.normalise_sinhala(JOINED) == JOINED
    assert qc_checks.normalise_sinhala("අවශ්\u200dය") == "අවශ්\u200dය"
    assert qc_checks.normalise_sinhala("නැති\u200d කරන්න\u200c") == "නැති කරන්න"
    assert qc_checks.sinhala_match_key(JOINED) == APART


def test_the_proofreader_sees_the_correct_spelling():
    line = f"{JOINED} තියෙනවද?"
    _proof, prompts = proofread([obs(line, 1.0), obs(line, 1.5)], [])
    assert JOINED in prompts[0]


def test_x_likely_x_is_never_reported():
    line = f"{JOINED} තියෙනවද?"
    proof, _ = proofread([obs(line, 1.0), obs(line, 1.5)], [flag(line, APART, JOINED)])
    assert proof["items"] == []


def test_a_model_answer_without_the_joiner_still_matches_its_line():
    line = f"මේ {JOINED} පුලුවන්"
    rows = [flag(line.replace("\u200d", ""), "පුලුවන්", "පුළුවන්")]
    proof, _ = proofread([obs(line, 1.0), obs(line, 1.5)], rows)
    assert [i["suspected_word"] for i in proof["items"]] == ["පුලුවන්"]


def test_a_word_the_ocr_also_read_correctly_is_not_a_typo():
    right, wrong = "සම්පූර්ණයෙන්ම නොමිලේ තමයි", "සම්පුර්ණයෙන්ම නොමිලේ තමයි"
    texts = [obs(right, 45.0), obs(right, 45.5), obs(wrong, 46.0), obs(wrong, 46.5)]
    proof, _ = proofread(texts, [flag(wrong, "සම්පුර්ණයෙන්ම", "සම්පූර්ණයෙන්ම")])
    assert proof["items"] == []


@pytest.mark.parametrize(("wrong", "right"), [
    ("පුලුවන්", "පුළුවන්"), ("කලුවීම", "කළුවීම"), ("කරන්නන", "කරන්න"),
])
def test_a_real_typo_is_still_reported(wrong, right):
    line = f"එන්න {wrong}"
    proof, _ = proofread([obs(line, 1.0), obs(line, 1.5)], [flag(line, wrong, right)])
    assert [i["suspected_word"] for i in proof["items"]] == [wrong]


def test_every_caption_is_checked_and_a_limit_is_said():
    texts = [obs(f"සිංහල වචන {n}{t}", n * 3 + t / 2, (0.1, 0.1, 0.2, 0.9)) for n in range(45) for t in (0,)]
    proof, _ = proofread(texts, [])
    assert proof["lines_checked"] == 45
    assert proof["notes"] == []

    proof, _ = proofread(texts, [], max_lines=40)
    assert proof["lines_checked"] == 40
    assert "first 40 of 45" in proof["notes"][0]["message"]
    assert not proof["notes"][0]["warning_type"].endswith("_failure")
