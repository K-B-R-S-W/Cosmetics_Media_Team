"""Who this deployment's AI works for.

A company describes itself in ONE row of its own database: ``settings`` key
``company_profile``. Nothing company-specific is kept in the code. Fields (all optional):

  name, sector            used in the AI prompts
  categories              [{"key": "collagen", "description": "..."}, ...] for the classifier
  transcript_hint         vocabulary hint for speech-to-text
  claim_rules             what the brand reviewer must flag
  websites, phones        approved contacts for the on-screen contact check
  own_watermark_texts, approved_phrases
  brand_catalog, term_catalog   spelling catalogues, one "Entry | variant" string per item

No row and no other-company ``COMPANY_KEY`` means the original deployment: every caller
keeps its built-in text and files, unchanged. A deployment whose ``COMPANY_KEY`` names
another company NEVER falls back to those, even when its row cannot be read.
"""

from __future__ import annotations

import logging
import os
import time
from typing import Any

logger = logging.getLogger("config.company_profile")

SETTINGS_KEY = "company_profile"
ORIGINAL_COMPANY_PREFIX = "cosmetics"
_CACHE_TTL_SEC = 60.0
_cache: tuple[float, dict[str, Any] | None] | None = None


def _env(name: str) -> str:
    return (os.getenv(name) or "").strip()


def is_other_company_env() -> bool:
    key = _env("COMPANY_KEY").lower()
    return bool(key) and not key.startswith(ORIGINAL_COMPANY_PREFIX)


def _read_row() -> dict[str, Any] | None:
    try:
        from db.client import get_db

        res = (get_db().table("settings").select("value")
               .eq("key", SETTINGS_KEY).maybe_single().execute())
        value = res.data.get("value") if res and isinstance(res.data, dict) else None
        return value if isinstance(value, dict) and value else None
    except Exception as exc:
        logger.debug("company_profile could not be read (%s)", type(exc).__name__)
        return None


def get_profile() -> dict[str, Any] | None:
    """The company's profile, or None for the original deployment."""
    global _cache
    now = time.monotonic()
    if _cache is not None and now - _cache[0] < _CACHE_TTL_SEC:
        return _cache[1]
    profile = _read_row()
    if profile is None and _cache is not None and _cache[1] is not None:
        profile = _cache[1]  # a read that fails later never changes the company
    if profile is None and is_other_company_env():
        profile = {"name": _env("BRAND_NAME") or _env("COMPANY_KEY")}
    _cache = (now, profile)
    return profile


def clear_cache() -> None:
    global _cache
    _cache = None


def _replacements(profile: dict[str, Any]) -> list[tuple[str, str]]:
    name = str(profile.get("name") or "this company")
    sector = str(profile.get("sector") or "retail")
    # Longest and most specific first; the bare name goes last.
    return [
        ("cosmetics retail brands", f"{sector} retail brands"),
        ("cosmetics retailer", f"{sector} retailer"),
        ("cosmetics brand", f"{sector} brand"),
        ("explains a skincare/beauty concept or routine", f"explains a {sector} topic or routine"),
        ("before-and-after skin/look reveal", "before-and-after reveal"),
        ("a common skin/hair pain point (e.g. acne, dark spots, dryness)",
         "a common customer need or problem"),
        ('("Clear skin in 7 days", "Most pigmented lipstick in SL")',
         '("You are taking this at the wrong time", "Best seller in SL")'),
        ("Cosmetics.lk", name),
    ]


def localise(text: str, *, for_format: bool = False) -> str:
    """``text`` rewritten for this company; unchanged for the original deployment.

    ``for_format=True`` is for templates that still go through ``str.format``.
    """
    profile = get_profile()
    if profile is None:
        return text
    for old, new in _replacements(profile):
        if for_format:
            new = new.replace("{", "{{").replace("}", "}}")
        text = text.replace(old, new)
    return text


def categories() -> list[tuple[str, str]]:
    """The company's own video categories as (key, description); empty = built-in."""
    profile = get_profile() or {}
    out: list[tuple[str, str]] = []
    for item in profile.get("categories") or []:
        if isinstance(item, dict) and str(item.get("key") or "").strip():
            out.append((str(item["key"]).strip().lower(), str(item.get("description") or "").strip()))
    return out
