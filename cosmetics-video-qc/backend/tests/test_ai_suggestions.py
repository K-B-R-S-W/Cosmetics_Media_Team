from __future__ import annotations

import re
from pathlib import Path

import pytest

from agents.ai_suggestions import (
    MAX_SUGGESTIONS_PER_VIDEO,
    build_ai_suggestions_with_drops,
    dedupe_ai_suggestions,
)

PROMPTS_DIR = Path(__file__).resolve().parents[1] / "prompts"


def test_audio_claim_quoting_speech_is_kept():
    findings = [
        {
            "title": "Soften the overnight cure claim",
            "description": "The speaker makes a medical cure claim.",
            "evidence": "At 4.2s the narrator says 'cures acne overnight', which raises cosmetics claim risk and should be softened.",
            "severity": "must_fix",
            "timestamp_start_sec": 4.2,
            "timestamp_end_sec": 6.5,
        }
    ]
    kept, dropped = build_ai_suggestions_with_drops(findings, agent="audio", model="mock-model")

    assert dropped == {}
    assert len(kept) == 1
    assert kept[0]["title"] == "Soften the overnight cure claim"
    assert "cures acne overnight" in kept[0]["evidence"]


def test_transcription_note_is_still_dropped():
    findings = [
        {
            "title": "Fix transcription spacing",
            "description": "Transcription has an extra pause.",
            "evidence": "The transcription splits the sentence at 2.0s.",
            "timestamp_start_sec": 2.0,
        }
    ]
    kept, dropped = build_ai_suggestions_with_drops(findings, agent="audio")

    assert kept == []
    assert dropped == {"transcript_event": 1}


@pytest.mark.parametrize(
    "title",
    [
        "Face is half in shadow",
        "Lighting is uneven",
        "Product shown on table",
        "Presenter holds serum bottle",
        "Background music is loud",
    ],
)
def test_purely_descriptive_items_are_dropped(title):
    findings = [
        {
            "title": title,
            "evidence": "Observed at 3.0s in the main shot.",
            "timestamp_start_sec": 3.0,
        }
    ]
    kept, dropped = build_ai_suggestions_with_drops(findings, agent="visual")

    assert kept == []
    assert dropped == {"not_actionable": 1}


@pytest.mark.parametrize(
    "title,evidence",
    [
        ("Fix brand spelling error", "At 2.0s Garnier is misspelled on screen."),
        ("Verify phone number", "At 5.0s the phone number 0719998888 is displayed."),
        ("Raise integrated loudness", "At 1.0s audio measures -19.5 LUFS."),
    ],
)
def test_deterministic_duplicates_are_dropped(title, evidence):
    findings = [
        {
            "title": title,
            "evidence": evidence,
            "timestamp_start_sec": 2.0,
        }
    ]
    kept, dropped = build_ai_suggestions_with_drops(findings, agent="visual")

    assert kept == []
    assert dropped == {"deterministic_duplicate": 1}


@pytest.mark.parametrize(
    "title,evidence",
    [
        (
            "Fix the truncated text in the product name overlay",
            "At 3.0s the overlay appears incomplete.",
        ),
        (
            "Correct the cropped 1st place graphic",
            "At 5.0s the badge looks cut on the right.",
        ),
        (
            "Adjust the product name overlay timing",
            "At 4.0s the text overlay reads 'Vitamin C12 Se', cutting off the rest of the word.",
        ),
    ],
)
def test_text_truncation_claims_are_dropped(title, evidence):
    findings = [
        {
            "title": title,
            "evidence": evidence,
            "timestamp_start_sec": 3.0,
        }
    ]
    kept, dropped = build_ai_suggestions_with_drops(findings, agent="visual")

    assert kept == []
    assert dropped == {"text_truncation_claim": 1}


@pytest.mark.parametrize(
    "title",
    [
        "Shorten the product name overlay",
        "Move the face mask image to reveal the product",
        "Tighten the pause after the introductory hook",
        "Crop the shot tighter on the product",
    ],
)
def test_non_truncation_edit_suggestions_are_kept(title):
    findings = [
        {
            "title": title,
            "evidence": "Observed at 3.0s; tightening this improves visual clarity.",
            "timestamp_start_sec": 3.0,
        }
    ]
    kept, dropped = build_ai_suggestions_with_drops(findings, agent="visual")

    assert dropped == {}
    assert len(kept) == 1
    assert kept[0]["title"] == title


@pytest.mark.parametrize("prompt_name", ["visual_prompt.txt", "brand_prompt.txt", "audio_prompt.txt"])
def test_finder_prompts_forbid_reporting_animated_text_as_truncated(prompt_name):
    text = " ".join((PROMPTS_DIR / prompt_name).read_text(encoding="utf-8").lower().split())
    assert "truncated" in text
    assert "animate in and out" in text


def test_cap_is_three_per_video_across_all_reviewers():
    visual = [
        {
            "id": f"ai-visual-{i}",
            "source": "ai_finder",
            "agent": "visual",
            "measured": False,
            "title": f"Brighten shot {i}",
            "evidence": f"At {i}.0s the subject is dark; brightening improves clarity.",
            "timestamp_start_sec": float(i),
            "timestamp_end_sec": float(i) + 0.5,
        }
        for i in range(1, 4)
    ]
    brand = [
        {
            "id": f"ai-brand-{i}",
            "source": "ai_finder",
            "agent": "brand",
            "measured": False,
            "title": f"Hold packshot {i}",
            "evidence": f"At {i + 10}.0s the bottle cuts away quickly; holding improves brand recall.",
            "timestamp_start_sec": float(i + 10),
            "timestamp_end_sec": float(i + 10) + 0.5,
        }
        for i in range(1, 4)
    ]
    audio = [
        {
            "id": f"ai-audio-{i}",
            "source": "ai_finder",
            "agent": "audio",
            "measured": False,
            "title": f"Lower music track {i}",
            "evidence": f"At {i + 20}.0s music competes with speech; ducking improves intelligibility.",
            "timestamp_start_sec": float(i + 20),
            "timestamp_end_sec": float(i + 20) + 0.5,
        }
        for i in range(1, 4)
    ]
    dropped: dict[str, dict[str, int]] = {}
    merged = dedupe_ai_suggestions(visual + brand + audio, dropped)

    assert len(merged) == MAX_SUGGESTIONS_PER_VIDEO == 3
    total_over_limit = sum(counts.get("over_limit", 0) for counts in dropped.values())
    assert total_over_limit == 6        # nine candidates, three kept


@pytest.mark.parametrize("prompt_name", ["visual_prompt.txt", "brand_prompt.txt", "audio_prompt.txt"])
def test_no_price_cta_or_logo_wording_remains_in_any_prompt(prompt_name):
    text = (PROMPTS_DIR / prompt_name).read_text(encoding="utf-8")
    forbidden = re.compile(
        r"\bprice(?:s|d|ing)?\b|\bcta\b|call[-\s]?to[-\s]?action|\blogo(?:s)?\b"
        r"|\bshop\s+now\b|\bbuy\s+now\b|\blink\s+in\s+bio\b",
        re.IGNORECASE,
    )
    matches = forbidden.findall(text)
    assert matches == [], f"{prompt_name} still mentions forbidden terms: {matches}"
