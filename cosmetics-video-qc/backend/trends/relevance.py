"""Relevance of a reel to cosmetics.lk, from editable category keywords.

Pure functions: no I/O, no clock. A category has include and exclude keywords
(lower-case, edited in Settings). A reel's caption (hashtags included) is matched against
every active category. The seed term that found a reel is NOT matched: a search always
contains its own term, so matching it would make every reel look relevant.

* each distinct include keyword found in the caption adds 0.5 (two hits = full score);
* a reel found by a seed that belongs to that category gets +0.3, but only on top of
  at least one caption hit (the seed alone never makes a reel relevant);
* any exclude keyword multiplies that category's score by 0.3;
* the best category wins (ties: lowest ``sort_order``).

``score`` is None only when no category is configured, meaning "not scored". Low
scores are flagged by the caller (``is_low_relevance``), never dropped.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Any

from trends.constants import (
    COUNTRY_LK,
    LOW_RELEVANCE_THRESHOLD,
    REGION_TAG_GLOBAL,
    REGION_TAG_LK,
)

HIT_WEIGHT = 0.5
SEED_BONUS = 0.3
EXCLUDE_FACTOR = 0.3


def _keywords(value: Any) -> list[str]:
    if not isinstance(value, (list, tuple)):
        return []
    seen: list[str] = []
    for item in value:
        text = str(item or "").strip().lower()
        if text and text not in seen:
            seen.append(text)
    return seen


def _contains(haystack: str, keyword: str) -> bool:
    """Whole-word match, so 'spf' does not match inside another word.

    A hashtag matches too: '#skincare' has a non-word '#' before 'skincare'.

    A keyword in another script (Sinhala, Tamil) is matched as plain text: those
    languages add endings to a word (the Sinhala for "skin" becomes "to the skin" or
    "of the skin"), so a whole-word rule would miss almost every real caption. The
    keyword list is what keeps that safe: use specific words, not short common ones.
    """
    if not keyword.isascii():
        return keyword in haystack
    if re.search(rf"(?<!\w){re.escape(keyword)}(?!\w)", haystack) is not None:
        return True
    # Hashtags glue words together (#professionalskincare, #skincareroutine): a one-word
    # keyword counts when it sits inside a hashtag.
    if " " not in keyword and "-" not in keyword:
        return re.search(rf"#\w*{re.escape(keyword)}\w*", haystack) is not None
    return False


def _haystack(row: dict) -> str:
    return str(row.get("caption") or "").lower()


def score_relevance(
    row: dict,
    categories: Iterable[dict],
    *,
    seed_categories: dict[str, str | None] | None = None,
) -> dict:
    """``{"category": slug|None, "score": float|None, "hits": [..]}`` for one reel."""
    cats = [cat for cat in categories if cat and cat.get("is_active", True)]
    if not cats:
        return {"category": None, "score": None, "hits": []}

    text = _haystack(row)
    seed_cats = {str(k).lower(): v for k, v in (seed_categories or {}).items() if v}
    found_by = row.get("found_by") or []
    if isinstance(found_by, str):
        found_by = [found_by]
    seed_category_set = {
        seed_cats[str(term).lower()] for term in found_by if str(term).lower() in seed_cats
    }

    best: tuple[float, int, str, list[str]] | None = None
    for cat in cats:
        slug = str(cat.get("slug") or "").strip()
        if not slug:
            continue
        includes = _keywords(cat.get("include_keywords"))
        excludes = _keywords(cat.get("exclude_keywords"))
        hits = [kw for kw in includes if _contains(text, kw)]
        score = HIT_WEIGHT * len(hits)
        if hits and slug in seed_category_set:
            score += SEED_BONUS
        score = min(1.0, score)
        if score > 0 and any(_contains(text, kw) for kw in excludes):
            score *= EXCLUDE_FACTOR
        order = int(cat.get("sort_order") or 0)
        candidate = (round(score, 4), -order, slug, hits)
        if best is None or candidate[:2] > best[:2]:
            best = candidate

    if best is None:
        return {"category": None, "score": None, "hits": []}
    score, _neg_order, slug, hits = best
    # A reel that matched nothing has no category: "Not categorised", never guessed.
    return {"category": slug if score > 0 else None, "score": score, "hits": hits}


def is_low_relevance(score: Any) -> bool:
    """True only for a real score under the threshold; None (unscored) is never low."""
    if score is None:
        return False
    try:
        return float(score) < LOW_RELEVANCE_THRESHOLD
    except (TypeError, ValueError):
        return False


def region_tag(country: Any, seed_regions: Iterable[str] | None = None) -> str:
    """'lk' when the reel is from Sri Lanka or only Sri Lanka seeds found it."""
    if str(country or "").strip().upper() == COUNTRY_LK:
        return REGION_TAG_LK
    regions = [str(region or "").strip().lower() for region in (seed_regions or [])]
    regions = [region for region in regions if region]
    if regions and all(region == "lk" for region in regions):
        return REGION_TAG_LK
    return REGION_TAG_GLOBAL


__all__ = ["is_low_relevance", "region_tag", "score_relevance"]
