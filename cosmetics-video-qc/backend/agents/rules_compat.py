"""One compatibility reader for rules.json and the live ``app_rules`` row.

RUN 2 (W1). ``backend/rules.json`` and the Supabase ``settings.app_rules`` value
carry the same values twice: a snake_case block (``platform_thresholds``,
``brand_rules``, ``budget_guardrails``) and a camelCase block (``platforms``,
``brand``, ``cost``). The two drifted (the live row has no ``facebook`` limit and
writes ``voice_music_headroom`` as ``"+6.0 dB"`` while the worker compares
decibels). This module is the single place that reconciles them, so no caller has
to know which block a deployment happens to carry.

Nothing here writes to the database and nothing here changes a stored row.
"""

from __future__ import annotations

import json
import math
import re
from pathlib import Path
from typing import Any

_RULES_PATH = Path(__file__).resolve().parent.parent / "rules.json"
_cached_rules: dict[str, Any] | None = None
_cached_mtime: float | None = None

# Owner-approved platform duration limits, in seconds.
#
# These are CORE limits, not defaults: they are used whenever a stored rules row
# omits a platform (rows saved before 2026-12-23 have no ``facebook`` key). They are a
# reach target (Instagram and YouTube treat longer videos differently), not the most a
# platform accepts. Mirrored in frontend/src/lib/durationLimit.js. They are
# deliberately integers, so nothing depends on parsing "60s max".
DURATION_LIMITS_SEC: dict[str, int] = {
    "tiktok": 180,
    "instagram": 180,
    "instagram_reels": 180,
    "shorts": 180,
    "youtube": 180,
    "facebook": 180,
}

# Aliases the worker and predictor already use for the same physical format.
DURATION_ALIASES: dict[str, str] = {
    "instagram_reels": "instagram",
    "reels": "instagram",
    "shorts": "youtube",
    "yt": "youtube",
    "facebook_reels": "facebook",
}

# The env-var name the audio code reads; the default is the one that runs.
VOICE_MUSIC_ENV = "AUDIO_VOICE_MUSIC_MIN_DIFF_DB"
VOICE_MUSIC_DEFAULT_DB = -6.0


def _as_float(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _block(rules: dict[str, Any] | None, *names: str) -> dict[str, Any]:
    """First mapping among ``names`` on ``rules`` (snake_case or camelCase)."""
    data = rules if isinstance(rules, dict) else {}
    for name in names:
        value = data.get(name)
        if isinstance(value, dict):
            return value
    return {}


def load_compat_rules(path: str | Path | None = None) -> dict[str, Any]:
    """The on-disk rules, cached by mtime.

    Deliberately disk-only: ``agents.rules_lookup.load_rules`` prefers the live
    Supabase row, which would make a unit test depend on the network. Callers that
    already hold a rules dict (the worker does) pass it in directly instead.
    """
    global _cached_rules, _cached_mtime
    target = Path(path) if path else _RULES_PATH
    try:
        mtime = target.stat().st_mtime
    except OSError:
        return {}
    if _cached_rules is not None and _cached_mtime == mtime:
        return _cached_rules
    try:
        with open(target, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return _cached_rules or {}
    if not isinstance(data, dict):
        return _cached_rules or {}
    _cached_rules = data
    _cached_mtime = mtime
    return data


def _first_number(mappings: list[dict[str, Any]], *keys: str) -> float | None:
    for mapping in mappings:
        for key in keys:
            number = _as_float(mapping.get(key))
            if number is not None:
                return number
    return None


def canonical_platform(platform: str) -> str:
    """Fold an alias onto the key the limits are stored under."""
    key = str(platform or "").strip().lower()
    return DURATION_ALIASES.get(key, key)


def duration_limit_sec(rules: dict[str, Any] | None, platform: str) -> int | None:
    """The duration limit for one platform, from the rules row or the core map.

    Precedence: a stored integer ``max_duration_sec`` (snake_case block, then the
    camelCase flat strings), then the owner-approved core map. A platform that is
    unknown to both returns None, so a caller can decide to skip rather than
    invent a limit.
    """
    key = canonical_platform(platform)
    if not key:
        return None

    nested = _block(rules, "platform_thresholds")
    flat = _block(rules, "platforms")

    stored = _first_number(
        [nested.get(key) or {}, _block(nested, key)],
        "max_duration_sec",
        "maxDurationSec",
    )
    if stored is None:
        # camelCase flat strings: tiktokMaxDuration / reelsMaxDuration / shortsMaxDuration
        camel_keys = {
            "tiktok": "tiktokMaxDuration",
            "instagram": "reelsMaxDuration",
            "youtube": "shortsMaxDuration",
            "facebook": "facebookMaxDuration",
        }
        camel = camel_keys.get(key)
        if camel:
            stored = _seconds_from_text(flat.get(camel))

    if stored is not None and stored > 0:
        return int(round(stored))

    core = DURATION_LIMITS_SEC.get(key)
    return int(core) if core else None


def _seconds_from_text(value: Any) -> float | None:
    """Parse "60s max", "90 seconds", "60", 60, "3 min" and "3:00" into seconds."""
    number = _as_float(value)
    if number is not None:
        return number
    text = str(value or "").strip().lower()
    clock = re.match(r"(\d+):([0-5]\d)(?!\d)", text)
    if clock:
        return float(int(clock.group(1)) * 60 + int(clock.group(2)))
    minutes = re.match(r"(\d+(?:\.\d+)?)\s*(?:m|mins?|minutes?)(?![a-z])", text)
    if minutes:
        return float(minutes.group(1)) * 60
    match = re.search(r"-?\d+(?:\.\d+)?", text)
    return float(match.group(0)) if match else None


def duration_limits(rules: dict[str, Any] | None, platforms: list[str] | None) -> dict[str, int]:
    """A resolved ``{platform: seconds}`` map for the platforms asked for.

    With no ``platforms`` the full core map is returned. An alias resolves to the
    canonical key, so ``instagram_reels`` yields the same limit as ``instagram``
    and never a missing entry.
    """
    wanted = [canonical_platform(p) for p in (platforms or DURATION_LIMITS_SEC)]
    resolved: dict[str, int] = {}
    for platform in wanted:
        limit = duration_limit_sec(rules, platform)
        if limit is not None:
            resolved[platform] = limit
    return resolved


def voice_music_min_diff_db(rules: dict[str, Any] | None = None) -> float:
    """The voice-over-music margin in decibels, negative meaning music may be louder.

    Accepted stored forms, in order:

    * ``-6`` (number) and ``"-6 dB"`` — already the code's sign convention;
    * ``"+6.0 dB"`` / ``"6.0 dB"`` / ``6`` — the live row's *headroom* wording,
      meaning "voice must be 6 dB above music", which is ``-6`` in this
      convention (``voice_rms - music_rms >= -6``).

    The sign convention is decided here once, so a stored value can never invert
    the comparison silently.
    """
    nested = _block(rules, "platform_thresholds")
    flat = _block(rules, "platforms")
    raw = nested.get("voice_music_headroom")
    if raw is None:
        raw = nested.get("voiceMusicHeadroom")
    if raw is None:
        raw = flat.get("voiceMusicHeadroom")
    if raw is None:
        raw = flat.get("voice_music_headroom")
    if raw is None:
        return VOICE_MUSIC_DEFAULT_DB
    return normalise_voice_music_db(raw)


def normalise_voice_music_db(value: Any) -> float:
    """Convert any accepted stored form to the negative-margin convention."""
    number = _as_float(value)
    if number is None:
        match = re.search(r"-?\d+(?:\.\d+)?", str(value or ""))
        number = float(match.group(0)) if match else None
    if number is None:
        return VOICE_MUSIC_DEFAULT_DB
    # A positive value is written as "headroom above music"; the code compares
    # voice-minus-music against a negative margin, so flip the sign once.
    return -abs(number) if number > 0 else number


def brand_block(rules: dict[str, Any] | None) -> dict[str, Any]:
    """The brand rules, snake_case preferred then camelCase, as one mapping."""
    nested = _block(rules, "brand_rules")
    camel = _block(rules, "brand")
    return {
        "prohibited_claims": nested.get("prohibited_claims") or camel.get("prohibitedClaims"),
        "mandatory_cta": nested.get("mandatory_cta") or camel.get("mandatoryCta"),
        "transformation_disclaimer": nested.get("transformation_disclaimer")
        or camel.get("transformationDisclaimer"),
    }


def cost_block(rules: dict[str, Any] | None) -> dict[str, Any]:
    """The cost guardrails, snake_case preferred then camelCase."""
    nested = _block(rules, "budget_guardrails")
    camel = _block(rules, "cost")
    return {
        "daily_spend_cap": nested.get("daily_spend_cap") or camel.get("dailySpendCap"),
        "monthly_budget_ceiling": nested.get("monthly_budget_ceiling")
        or camel.get("monthlyBudgetCeiling"),
        "primary_vision_model": nested.get("primary_vision_model")
        or camel.get("primaryVisionModel"),
        "transcription_provider": nested.get("transcription_provider")
        or camel.get("transcriptionProvider"),
        "fallback_policy": nested.get("fallback_policy") or camel.get("fallbackPolicy"),
    }


def platform_settings(rules: dict[str, Any] | None) -> dict[str, Any]:
    """The non-duration platform settings, snake_case preferred then camelCase."""
    nested = _block(rules, "platform_thresholds")
    flat = _block(rules, "platforms")
    return {
        "hook_window_sec": _first_number([nested, flat], "hook_window_sec", "hookWindowSec"),
        "min_scene_changes": _first_number([nested, flat], "min_scene_changes", "minSceneChanges"),
        "target_lufs": nested.get("target_lufs") or flat.get("targetLufs"),
        "voice_music_min_diff_db": voice_music_min_diff_db(rules),
    }
