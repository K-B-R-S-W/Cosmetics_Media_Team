"""The second look at Sinhala captions: blind, one call, and never able to fail a job."""

from __future__ import annotations

import pytest
from PIL import Image

from preprocessor import caption_recheck, qc_checks
from worker import orchestrator

BOX = [0.40, 0.10, 0.45, 0.90]
TYPO_LINE = "ඔයාටත් පුලුවන්"
GOOD_LINE = "ඔයාටත් පුළුවන්"
JOINED_LINE = "ප්\u200dරශ්න තියෙනවද"


def obs(text, ts):
    return {
        "raw_text": text, "box_2d": BOX, "language": "si", "legibility": "clear",
        "clipped_by_edge": False, "edge_contact": False, "text_kind": "overlay",
        "timestamp_sec": ts, "span_sec": 0.5, "frame_index": int(ts * 2),
    }


def facts(*lines):
    texts = []
    for index, line in enumerate(lines):
        texts += [obs(line, index * 5 + step / 2) for step in range(3)]
    return {"status": "measured", "texts": texts, "frames": [], "watermarks": []}


def finding(line=TYPO_LINE, word="පුලුවන්", correction="පුළුවන්", ts=0.0):
    return {"line": line, "raw_text": line, "suspected_word": word,
            "suggested_correction": correction, "reason": "typo", "confidence": 0.9,
            "first_ts": ts, "end_ts": ts + 1.5, "box_2d": BOX}


@pytest.fixture
def vision(monkeypatch):
    """A fake video and a fake model: set ``answer`` to what the picture shows."""
    state = {"answer": lambda number: (TYPO_LINE, "none"), "calls": []}
    monkeypatch.setattr(caption_recheck, "grab_frame", lambda _v, _ts: Image.new("RGB", (1080, 1920)))

    def fake(prompt, images=None, **kwargs):
        state["calls"].append({"prompt": prompt, "images": images, **kwargs})
        rows = []
        for number in range(1, len(images) + 1):
            text, letters = state["answer"](number)
            rows.append({"crop": number, "text": text, "letters": letters})
        return {"crops": rows}

    monkeypatch.setattr(caption_recheck, "call_gemini", fake)
    return state


def recheck(ocr, items=(), transcript="", **kwargs):
    proof = {"status": "measured", "items": list(items), "notes": []}
    return caption_recheck.recheck_captions("clip.mp4", ocr, proof, transcript, **kwargs)


def test_a_mistake_seen_on_the_picture_is_kept_even_when_speech_is_correct(vision):
    result = recheck(facts(TYPO_LINE), [finding()], transcript=GOOD_LINE)
    assert [i["double_checked"] for i in result["items"]] == [True]


def test_a_word_that_is_correct_on_the_picture_is_dropped(vision):
    vision["answer"] = lambda number: (GOOD_LINE, "none")
    assert recheck(facts(TYPO_LINE), [finding()])["items"] == []


def test_both_looks_must_show_the_mistake(vision):
    vision["answer"] = lambda number: ((TYPO_LINE if number == 1 else GOOD_LINE), "none")
    assert recheck(facts(TYPO_LINE), [finding()])["items"] == []


def test_the_prompt_is_blind_and_everything_goes_in_one_call(vision):
    recheck(facts(TYPO_LINE, JOINED_LINE), [finding()])
    assert len(vision["calls"]) == 1
    prompt = vision["calls"][0]["prompt"]
    assert "පුලුවන්" not in prompt and "පුළුවන්" not in prompt
    assert len(vision["calls"][0]["images"]) == 3  # caption, closer word, conjunct caption


@pytest.mark.parametrize(("transcript", "kept"), [(GOOD_LINE, []), ("", [False])])
def test_a_failed_call_falls_back_to_the_transcript(vision, monkeypatch, transcript, kept):
    def down(*_a, **_k):
        raise RuntimeError("down")

    monkeypatch.setattr(caption_recheck, "call_gemini", down)
    result = recheck(facts(TYPO_LINE), [finding()], transcript=transcript)
    assert [i["double_checked"] for i in result["items"]] == kept
    assert result["notes"][0]["warning_type"] == "caption_recheck_unavailable"
    assert not orchestrator._is_degrading_warning(result["notes"][0])


def test_little_time_left_skips_the_call(vision):
    result = recheck(facts(TYPO_LINE), [finding()], remaining_sec=120)
    assert vision["calls"] == []
    assert result["items"][0]["double_checked"] is False


def test_nothing_suspicious_costs_nothing(vision):
    assert recheck(facts(GOOD_LINE))["items"] == []
    assert vision["calls"] == []


def test_a_finding_past_the_limit_moves_up_when_an_earlier_one_is_dropped(vision):
    result = recheck(facts(TYPO_LINE), [finding()] * 6)
    assert len(result["items"]) == 5
    assert "6 possible" in caption_recheck.limit_note(result)["message"]
    assert caption_recheck.limit_note({"items": [1], "overflow": []}) is None


@pytest.mark.parametrize(("line", "expected"), [
    (JOINED_LINE, 1), ("ප්රශ්න තියෙනවද", 1), ("ක්\u200dරීම් එක", 1),
    ("අවශ්\u200dයතාවය", 0),   # ya is not judged
    ("පර්යේෂණ", 0), ("අල්රෙඩි", 0), (GOOD_LINE, 0),
])
def test_which_words_must_be_joined(line, expected):
    assert len(caption_recheck.conjunct_words(line)) == expected


# --------------------------------------------------------------------------- #
# the "Sinhala letters not joined" card
# --------------------------------------------------------------------------- #
def unjoined_issues(proof):
    context = qc_checks._Context(
        "clip.mp4", {"ocr": {}, "sinhala_proofread": proof}, qc_checks.load_thresholds(),
    )
    return qc_checks.check_sinhala_unjoined(context)


def test_letters_drawn_apart_make_one_card_with_every_time(vision):
    vision["answer"] = lambda number: ("x", "apart")
    ocr = facts(JOINED_LINE, "මේ ප්\u200dරශ්නවලට", "තව ක්\u200dරීම් එකක්")
    issues = unjoined_issues(recheck(ocr))
    assert len(issues) == 1
    assert issues[0].severity == "RECOMMENDED"
    assert issues[0].title == "Sinhala letters not joined"
    assert len(issues[0].evidence["values"]["ranges"]) == 3
    for when in ("0.0 s", "5.0 s", "10.0 s"):
        assert when in issues[0].description
    assert "ප්\u200dරශ්න" in issues[0].description  # quoted with its joiner


@pytest.mark.parametrize("letters", ["joined", "none", "unclear"])
def test_no_card_unless_the_picture_shows_them_apart(vision, letters):
    vision["answer"] = lambda number: ("x", letters)
    assert unjoined_issues(recheck(facts(JOINED_LINE))) == []


def test_an_unanswered_check_is_said_not_hidden(vision):
    with pytest.raises(qc_checks.CheckUnavailable):
        unjoined_issues(recheck(facts(JOINED_LINE), remaining_sec=10))
    assert unjoined_issues({"status": "measured", "items": []}) == []
