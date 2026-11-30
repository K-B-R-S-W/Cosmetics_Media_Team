"""Scoring for Trends: outlier multiple, share rate, dedupe, first-seen.

All functions are pure so the rules are testable without a database or a network.
The two derived metrics are exactly the ones the card shows:

    outlier    = views / creator_followers     (None when followers are unknown/0)
    share_rate = shares / views                (None when views are 0)
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime
from typing import Any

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


def with_metrics(row: dict) -> dict:
    """Return the row with outlier and share_rate filled in (presentation inputs)."""
    enriched = dict(row)
    enriched["outlier"] = outlier(row.get("views"), row.get("creator_followers"))
    enriched["share_rate"] = share_rate(row.get("shares"), row.get("views"))
    return enriched


# The three sort keys the UI offers. Unknown values fall back to outlier so a bad
# query string cannot produce an unsorted list.
SORT_KEYS = ("outlier", "views", "share_rate")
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
        ok, reason = should_keep(row, now=now, window_days=window_days, min_views=min_views)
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
    "merge_first_seen",
    "outlier",
    "score_scan",
    "share_rate",
    "sort_items",
    "sort_key_value",
    "with_metrics",
]
