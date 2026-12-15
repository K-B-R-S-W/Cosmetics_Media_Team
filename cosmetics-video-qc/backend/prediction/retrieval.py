"""
prediction/retrieval.py — real-data-only comparable pools.

There is no built-in view list. A tier is used only when it has at least
MIN_SAMPLE real posts; otherwise the largest real tier is returned with tier
"insufficient" so the scorer can say "found M", and it never invents a pool.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any

from competitors.scope import drop_excluded, excluded_social_names
from db.client import get_db
from agents.content_types import apply_content_type_filter
from prediction.limits import MIN_SAMPLE

logger = logging.getLogger("prediction.retrieval")


def normalize_platform(platform: str | None) -> str:
    """Canonical platform key normalization."""
    if not platform:
        return "instagram"
    p = str(platform).strip().lower()
    if "tiktok" in p or p == "tt":
        return "tiktok"
    if "youtube" in p or "shorts" in p or p == "yt":
        return "youtube"
    if "facebook" in p or "fb" in p:
        return "facebook"
    return "instagram"


@dataclass
class ComparablePoolsResult:
    own_post_views: list[int] = field(default_factory=list)
    competitor_post_views: list[int] = field(default_factory=list)
    matched_own_posts: list[dict[str, Any]] = field(default_factory=list)
    matched_comp_posts: list[dict[str, Any]] = field(default_factory=list)
    own_match_tier: str = "no_data"
    competitor_match_tier: str = "no_data"


def _tier_rows(db: Any, table: str, platform: str, *, content_type: str | None, product_category: str | None, excluded: frozenset[str] = frozenset()) -> list[dict[str, Any]]:
    columns = "id, views, posted_at, content_type, product_category"
    if excluded:
        columns += ", competitor_name"
    query = (
        db.table(table)
        .select(columns)
        .eq("platform", platform)
    )
    if content_type:
        query = apply_content_type_filter(query, content_type)
    if product_category:
        query = query.eq("product_category", product_category)
    # Excluded brands are dropped after the read, so read wider and trim back to 100.
    rows = (
        query.gt("views", 0)
        .order("posted_at", desc=True)
        .limit(400 if excluded else 100)
        .execute()
        .data
        or []
    )
    return drop_excluded(rows, excluded)[:100]


def _cascade(db: Any, table: str, platform: str, content_type: str, product_category: str, excluded: frozenset[str] = frozenset()) -> tuple[list[dict[str, Any]], str]:
    tiers = [
        ("product_category+content_type", content_type, product_category),
        ("content_type", content_type, None),
        ("platform_only", None, None),
    ]
    best_rows: list[dict[str, Any]] = []
    for tier_name, tier_content, tier_category in tiers:
        rows = _tier_rows(
            db,
            table,
            platform,
            content_type=tier_content,
            product_category=tier_category,
            excluded=excluded,
        )
        if len(rows) > len(best_rows):
            best_rows = rows
        if len(rows) >= MIN_SAMPLE:
            return rows, tier_name
    if best_rows:
        return best_rows, "insufficient"
    return [], "no_data"


def fetch_comparable_pools(
    platform: str,
    content_type: str = "product",
    product_category: str = "general",
    db: Any = None,
) -> ComparablePoolsResult:
    """Cascading real-post retrieval. No built-in fallback pool."""
    norm_plat = normalize_platform(platform)
    c_type = str(content_type or "product").strip().lower()
    p_cat = str(product_category or "general").strip().lower()

    if db is None:
        try:
            db = get_db()
        except Exception as e:
            logger.warning("Database unavailable in fetch_comparable_pools: %s", e)
            return ComparablePoolsResult()

    try:
        own_rows, own_tier = _cascade(db, "own_posts", norm_plat, c_type, p_cat)
        # Switched-off and non-direct brands never enter a benchmark.
        comp_rows, comp_tier = _cascade(
            db, "competitor_posts", norm_plat, c_type, p_cat, excluded_social_names(db)
        )
    except Exception as e:
        logger.warning("Error fetching comparable pools: %s", e)
        return ComparablePoolsResult()

    return ComparablePoolsResult(
        own_post_views=[int(r["views"]) for r in own_rows if r.get("views")],
        competitor_post_views=[int(r["views"]) for r in comp_rows if r.get("views")],
        matched_own_posts=own_rows,
        matched_comp_posts=comp_rows,
        own_match_tier=own_tier,
        competitor_match_tier=comp_tier,
    )
