"""Scoring for Trends: outlier multiple, share rate, dedupe, first-seen.

All functions are pure so the rules are testable without a database or a network.
The two derived metrics are exactly the ones the card shows:

    outlier    = views / creator_followers     (None when followers are unknown/0)
    share_rate = shares / views                (None when views are 0)
"""

from __future__ import annotations

import math
from collections.abc import Iterable
from datetime import datetime, timezone
from typing import Any

from trends.constants import (
    TREND_REACH_FULL_MULTIPLE,
    TREND_ENGAGEMENT_FULL,
    TREND_SIZE_FULL_VIEWS,
    TREND_VELOCITY_FULL_VIEWS,
    TREND_WEIGHT_REACH,
    TREND_WEIGHT_RECENCY,
    TREND_WEIGHT_SIZE,
    TREND_WEIGHT_VELOCITY,
)
from trends.normalise import should_keep


def outlier(views: Any, followers: Any) -> float | None:
    """Views per follower. Unknown follower counts give None, never a divide-by-zero."""
    try:
        view_count = float(views or 0)
        follower_count = float(followers or 0)
    except (TypeError, ValueError):
        return None
    if follower_count <= 0 or view_count <= 0:
        return None
    return round(view_count / follower_count, 4)


def share_rate(shares: Any, views: Any) -> float | None:
    """Shares as a fraction of views (0..1), or None when there are no views."""
    try:
        share_count = float(shares or 0)
        view_count = float(views or 0)
    except (TypeError, ValueError):
        return None
    if view_count <= 0:
        return None
    return round(share_count / view_count, 8)


def _clamp01(value: float) -> float:
    return max(0.0, min(1.0, value))


def velocity_views(previous_views: Any, current_views: Any) -> int | None:
    """Views gained since the previous scan, or None when there is no earlier number.

    Never invented: a reel seen for the first time has no velocity.
    """
    if previous_views is None:
        return None
    try:
        previous = int(float(previous_views))
        current = int(float(current_views or 0))
    except (TypeError, ValueError):
        return None
    if previous <= 0:
        return None
    return max(0, current - previous)


def _log_norm(value: float, full: float) -> float:
    if value <= 0 or full <= 0:
        return 0.0
    return _clamp01(math.log10(1.0 + value) / math.log10(1.0 + full))


def trend_score(
    row: dict,
    *,
    now: datetime,
    window_days: int,
    relevance: float | None = None,
) -> float:
    """The blended 0..1 score the grid sorts on by default.

    relevance x (velocity, size, recency, reach). Without a velocity its weight is
    shared equally by size and recency, so a reel seen once is ranked on what is known.
    ``relevance`` None (unscored) counts as 1.0.
    """
    views = float(row.get("views") or 0)
    if views > 0:
        size = _log_norm(views, TREND_SIZE_FULL_VIEWS)
    else:
        # No view count (Facebook, hidden Instagram plays): size comes from engagement
        # against its own anchor, so the reel is neither zero-ranked nor given views.
        engagement = sum(float(row.get(key) or 0) for key in ("likes", "comments", "shares"))
        size = _log_norm(engagement, TREND_ENGAGEMENT_FULL)

    recency = 0.0
    posted = row.get("posted_at")
    if posted:
        try:
            when = datetime.fromisoformat(str(posted).replace("Z", "+00:00"))
            if when.tzinfo is None:
                when = when.replace(tzinfo=timezone.utc)
            age_days = (now - when.astimezone(timezone.utc)).total_seconds() / 86400.0
            recency = _clamp01(1.0 - age_days / max(1.0, float(window_days)))
        except ValueError:
            recency = 0.0

    reach_value = row.get("outlier")
    try:
        reach = _log_norm(float(reach_value), TREND_REACH_FULL_MULTIPLE) if reach_value else 0.0
    except (TypeError, ValueError):
        reach = 0.0

    velocity = row.get("velocity_views")
    if velocity is None:
        w_size = TREND_WEIGHT_SIZE + TREND_WEIGHT_VELOCITY / 2
        w_recency = TREND_WEIGHT_RECENCY + TREND_WEIGHT_VELOCITY / 2
        blended = w_size * size + w_recency * recency + TREND_WEIGHT_REACH * reach
    else:
        v_norm = _log_norm(float(velocity), TREND_VELOCITY_FULL_VIEWS)
        blended = (
            TREND_WEIGHT_VELOCITY * v_norm
            + TREND_WEIGHT_SIZE * size
            + TREND_WEIGHT_RECENCY * recency
            + TREND_WEIGHT_REACH * reach
        )
    factor = 1.0 if relevance is None else _clamp01(float(relevance))
    return round(factor * blended, 4)


def with_metrics(row: dict) -> dict:
    """Return the row with outlier and share_rate filled in (presentation inputs)."""
    enriched = dict(row)
    enriched["outlier"] = outlier(row.get("views"), row.get("creator_followers"))
    enriched["share_rate"] = share_rate(row.get("shares"), row.get("views"))
    return enriched


# The three sort keys the UI offers. Unknown values fall back to outlier so a bad
# query string cannot produce an unsorted list.
SORT_KEYS = ("trend_score", "velocity_views", "outlier", "views", "share_rate")
SORT_FALLBACK = "outlier"


def sort_key_value(row: dict, sort: str) -> float:
    value = row.get(sort if sort in SORT_KEYS else SORT_FALLBACK)
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


def sort_items(rows: Iterable[dict], sort: str) -> list[dict]:
    """Descending by the chosen metric, then by views so ties are deterministic."""
    ordered = sorted(
        rows,
        key=lambda row: (sort_key_value(row, sort), float(row.get("views") or 0)),
        reverse=True,
    )
    return ordered


def dedupe(rows: Iterable[dict]) -> list[dict]:
    """One row per video id. The first occurrence wins; ``found_by`` is merged.

    The task's rule is dedupe by video id only, so no other key is considered.
    """
    merged: dict[str, dict] = {}
    order: list[str] = []
    for row in rows:
        video_id = str(row.get("video_id") or "").strip()
        if not video_id:
            continue
        existing = merged.get(video_id)
        if existing is None:
            merged[video_id] = dict(row)
            order.append(video_id)
            continue
        # Keep the strongest numbers already seen and remember every seed.
        if float(row.get("views") or 0) > float(existing.get("views") or 0):
            seed_sources = existing.get("found_by")
            merged[video_id] = {**existing, **row}
            merged[video_id]["found_by"] = _merge_sources(seed_sources, row.get("found_by"))
        else:
            merged[video_id]["found_by"] = _merge_sources(existing.get("found_by"), row.get("found_by"))
    return [merged[video_id] for video_id in order]


def _merge_sources(first: Any, second: Any) -> list[str]:
    seen: list[str] = []
    for value in (first, second):
        if isinstance(value, str):
            items = [value]
        elif isinstance(value, (list, tuple)):
            items = [str(item) for item in value]
        else:
            items = []
        for item in items:
            text = str(item).strip()
            if text and text not in seen:
                seen.append(text)
    return seen


def merge_first_seen(existing: dict, incoming: dict) -> dict:
    """Numbers refresh, identity does not.

    A video seen again keeps ``first_seen_at`` (and the whole shortlist state) and
    takes the newer metrics, caption, cover and ``last_seen_at``.
    """
    preserved = {
        key: existing.get(key)
        for key in (
            "first_seen_at",
            "status",
            "note",
            "format_tag",
            "video_status",
            "video_key",
            "shortlisted_at",
            "last_played_at",
            "expires_at",
        )
    }
    refreshed = {**incoming}
    for key, value in preserved.items():
        if value is not None:
            refreshed[key] = value
    sources = _merge_sources(existing.get("found_by"), incoming.get("found_by"))
    refreshed["found_by"] = sources
    refreshed["first_seen_at"] = existing.get("first_seen_at") or incoming.get("first_seen_at")
    return refreshed


def score_scan(
    rows: Iterable[dict],
    *,
    now: datetime,
    window_days: int,
    min_views: int,
    min_engagement: int | None = None,
    keep_unmeasured: bool = False,
) -> dict:
    """Filter, dedupe, then score. Returns the kept rows and the exclusion tally.

    The order matters: filtering before dedupe means an ad with the same id as a
    clean row is dropped on its own, and the clean row survives.
    """
    kept: list[dict] = []
    excluded: dict[str, int] = {}
    found = 0
    for row in rows:
        found += 1
        ok, reason = should_keep(
            row, now=now, window_days=window_days, min_views=min_views,
            min_engagement=min_engagement, keep_unmeasured=keep_unmeasured,
        )
        if not ok:
            excluded[reason] = excluded.get(reason, 0) + 1
            continue
        kept.append(with_metrics(row))
    deduped = dedupe(kept)
    return {
        "items": deduped,
        "found": found,
        "kept": len(deduped),
        "excluded": sum(excluded.values()),
        "excluded_by_reason": excluded,
    }


__all__ = [
    "SORT_FALLBACK",
    "SORT_KEYS",
    "dedupe",
    "trend_score",
    "velocity_views",
    "merge_first_seen",
    "outlier",
    "score_scan",
    "share_rate",
    "sort_items",
    "sort_key_value",
    "with_metrics",
]
