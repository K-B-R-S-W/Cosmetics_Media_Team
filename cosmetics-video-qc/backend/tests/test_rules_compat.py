"""RUN 2 / W1: one integer duration map and one dB sign convention.

The live ``app_rules`` row has no ``facebook`` duration and writes
``voice_music_headroom`` as ``"+6.0 dB"`` (headroom wording) while the worker
compares ``voice_rms - music_rms`` against a negative margin. These tests pin the
reader that reconciles both, so a deployment cannot silently use 60 s for
Facebook or invert the audio comparison.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from agents.rules_compat import (
    DURATION_LIMITS_SEC,
    brand_block,
    canonical_platform,
    cost_block,
    duration_limit_sec,
    duration_limits,
    load_compat_rules,
    normalise_voice_music_db,
    voice_music_min_diff_db,
)

# The shape of the live settings row, as read in PR 0: youtube 60, no facebook.
LIVE_APP_RULES = {
    "platform_thresholds": {
        "tiktok": {"max_duration_sec": 60},
        "instagram": {"max_duration_sec": 90},
        "youtube": {"max_duration_sec": 60},
        "voice_music_headroom": "+6.0 dB",
    },
    "platforms": {
        "tiktokMaxDuration": "60s max",
        "reelsMaxDuration": "90s max",
        "shortsMaxDuration": "60s max",
        "voiceMusicHeadroom": "+6.0 dB",
    },
}


def test_core_map_matches_the_owner_approved_values():
    assert DURATION_LIMITS_SEC["tiktok"] == 180
    assert set(DURATION_LIMITS_SEC.values()) == {180}
    # The Settings page falls back to the same number.
    source = (Path(__file__).resolve().parents[2] / "frontend/src/lib/durationLimit.js").read_text(encoding="utf-8")
    assert "DEFAULT_DURATION_LIMIT_SEC = 180;" in source


def test_facebook_is_supplied_when_the_stored_row_omits_it():
    # The live row has no facebook key at all; the reader must still know the limit.
    assert "facebook" not in LIVE_APP_RULES["platform_thresholds"]
    assert duration_limit_sec(LIVE_APP_RULES, "facebook") == 180


def test_stored_integer_wins_over_the_core_map():
    rules = {"platform_thresholds": {"instagram": {"max_duration_sec": 120}}}
    assert duration_limit_sec(rules, "instagram") == 120


def test_free_text_flat_values_are_parsed_when_no_integer_is_stored():
    rules = {"platforms": {"tiktokMaxDuration": "45s max"}}
    assert duration_limit_sec(rules, "tiktok") == 45


@pytest.mark.parametrize("text, seconds", [
    ("180s max", 180), ("180", 180), ("90 seconds", 90), ("3 min", 180), ("3m", 180), ("1.5 minutes", 90), ("3:00", 180),
])
def test_minutes_are_never_read_as_seconds(text, seconds):
    assert duration_limit_sec({"platforms": {"facebookMaxDuration": text}}, "facebook") == seconds


def test_aliases_resolve_to_the_same_limit():
    assert canonical_platform("instagram_reels") == "instagram"
    assert canonical_platform("shorts") == "youtube"
    assert duration_limit_sec(LIVE_APP_RULES, "instagram_reels") == 90
    assert duration_limit_sec(LIVE_APP_RULES, "shorts") == 60


def test_unknown_platform_returns_none_rather_than_inventing_a_limit():
    assert duration_limit_sec(LIVE_APP_RULES, "myspace") is None


def test_duration_limits_map_for_the_requested_platforms():
    resolved = duration_limits(LIVE_APP_RULES, ["tiktok", "facebook"])
    assert resolved == {"tiktok": 60, "facebook": 180}


@pytest.mark.parametrize(
    "stored, expected",
    [
        (-6, -6.0),
        ("-6 dB", -6.0),
        ("+6.0 dB", -6.0),
        ("6.0 dB", -6.0),
        (6, -6.0),
        ("+6", -6.0),
    ],
)
def test_voice_music_accepts_both_sign_conventions(stored, expected):
    assert normalise_voice_music_db(stored) == expected


def test_voice_music_defaults_when_the_row_has_no_value():
    assert voice_music_min_diff_db({}) == -6.0


def test_voice_music_reads_the_live_headroom_wording():
    assert voice_music_min_diff_db(LIVE_APP_RULES) == -6.0


def test_voice_music_prefers_the_snake_case_block():
    rules = {
        "platform_thresholds": {"voice_music_headroom": "-9 dB"},
        "platforms": {"voiceMusicHeadroom": "+6.0 dB"},
    }
    assert voice_music_min_diff_db(rules) == -9.0


def test_duplicate_blocks_collapse_to_the_snake_case_values():
    rules = {
        "brand_rules": {"prohibited_claims": "cure", "mandatory_cta": "Shop Now"},
        "brand": {"prohibitedClaims": "other", "mandatoryCta": "other"},
        "budget_guardrails": {"daily_spend_cap": 20},
        "cost": {"dailySpendCap": 99},
    }
    assert brand_block(rules)["prohibited_claims"] == "cure"
    assert brand_block(rules)["mandatory_cta"] == "Shop Now"
    assert cost_block(rules)["daily_spend_cap"] == 20


def test_duplicate_blocks_fall_back_to_camel_case():
    rules = {"brand": {"prohibitedClaims": "cure"}, "cost": {"dailySpendCap": 20}}
    assert brand_block(rules)["prohibited_claims"] == "cure"
    assert cost_block(rules)["daily_spend_cap"] == 20


def test_repository_rules_json_is_readable_and_complete():
    rules = load_compat_rules()
    assert rules, "backend/rules.json must be readable"
    for platform in ("tiktok", "instagram", "youtube", "facebook"):
        assert duration_limit_sec(rules, platform) == 180
