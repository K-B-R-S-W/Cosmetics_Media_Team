"""Fill platform, category, region, relevance, velocity and trend score on scored rows.

Pure: the worker passes in the categories, the seeds' category/region maps and the
rows already stored (for the previous view count). Nothing here reads the database.
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime
from typing import Any

from trends.constants import DEFAULT_PLATFORM
from trends.relevance import region_tag, score_relevance
from trends.scoring import trend_score, velocity_views


def seed_maps(seeds: Iterable[dict]) -> tuple[dict[str, str | None], dict[str, str]]:
    """``(term -> category, term -> region)`` from the active seed rows."""
    categories: dict[str, str | None] = {}
    regions: dict[str, str] = {}
    for seed in seeds:
        term = str(seed.get("term") or "").strip().lower()
        if not term:
            continue
        categories[term] = seed.get("category") or None
        regions[term] = str(seed.get("region") or "global").strip().lower()
    return categories, regions


def enrich_rows(
    rows: Iterable[dict],
    *,
    platform: str = DEFAULT_PLATFORM,
    categories: list[dict],
    seeds: list[dict],
    existing: dict[str, dict] | None = None,
    now: datetime,
    window_days: int,
) -> list[dict]:
    seed_categories, seed_regions = seed_maps(seeds)
    previous = existing or {}
    out: list[dict] = []
    for row in rows:
        enriched = dict(row)
        found_by: Any = enriched.get("found_by") or []
        if isinstance(found_by, str):
            found_by = [found_by]
        relevance = score_relevance(enriched, categories, seed_categories=seed_categories)
        enriched["platform"] = platform
        enriched["category"] = relevance["category"]
        enriched["relevance_score"] = relevance["score"]
        enriched["relevance_hits"] = relevance["hits"]
        enriched["region_tag"] = region_tag(
            enriched.get("country"),
            [seed_regions.get(str(term).lower()) for term in found_by],
        )
        prior = previous.get(str(enriched.get("video_id")))
        enriched["velocity_views"] = velocity_views(
            prior.get("views") if prior else None, enriched.get("views")
        )
        enriched["trend_score"] = trend_score(
            enriched, now=now, window_days=window_days, relevance=relevance["score"]
        )
        out.append(enriched)
    return out


__all__ = ["enrich_rows", "seed_maps"]
