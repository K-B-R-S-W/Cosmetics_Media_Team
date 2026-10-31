"""
prediction/retrieval.py — Centralized 4-Tier Cascading Comparable Retrieval & Platform Normalization
Master Spec v1 (§10, §15, §16)
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any

from db.client import get_db

logger = logging.getLogger("prediction.retrieval")

DEFAULT_OWN_VIEWS = [15000, 25000, 35000, 48000]
DEFAULT_COMPETITOR_VIEWS = [20000, 32000, 50000]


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
    own_post_views: list[int] = field(default_factory=lambda: list(DEFAULT_OWN_VIEWS))
    competitor_post_views: list[int] = field(default_factory=lambda: list(DEFAULT_COMPETITOR_VIEWS))
    matched_own_posts: list[dict[str, Any]] = field(default_factory=list)
    matched_comp_posts: list[dict[str, Any]] = field(default_factory=list)
    own_match_tier: str = "fallback_pool"
    competitor_match_tier: str = "fallback_pool"


def fetch_comparable_pools(
    platform: str,
    content_type: str = "product",
    product_category: str = "general",
    db: Any = None,
) -> ComparablePoolsResult:
    """
    Executes the 4-tier cascading retrieval for own_posts (threshold >= 5)
    and competitor_posts (threshold >= 3).
    Tiers:
      1. product_category + content_type
      2. content_type
      3. platform_only
      4. fallback_pool
    """
    norm_plat = normalize_platform(platform)
    c_type = str(content_type or "product").strip().lower()
    p_cat = str(product_category or "general").strip().lower()

    if db is None:
        try:
            db = get_db()
        except Exception as e:
            logger.warning("Database unavailable in fetch_comparable_pools: %s", e)
            return ComparablePoolsResult()

    own_post_views = list(DEFAULT_OWN_VIEWS)
    competitor_post_views = list(DEFAULT_COMPETITOR_VIEWS)
    matched_own_posts: list[dict[str, Any]] = []
    matched_comp_posts: list[dict[str, Any]] = []
    own_match_tier = "fallback_pool"
    competitor_match_tier = "fallback_pool"

    try:
        # Tier 1: product_category + content_type
        t1_own = (
            db.table("own_posts")
            .select("id, views, posted_at, content_type, product_category")
            .eq("platform", norm_plat)
            .eq("content_type", c_type)
            .eq("product_category", p_cat)
            .gt("views", 0)
            .order("posted_at", desc=True)
            .limit(100)
            .execute()
        )
        t1_data = t1_own.data or []
        if len(t1_data) >= 5:
            own_post_views = [int(r["views"]) for r in t1_data if r.get("views")]
            matched_own_posts = t1_data
            own_match_tier = "product_category+content_type"
        else:
            # Tier 2: content_type
            t2_own = (
                db.table("own_posts")
                .select("id, views, posted_at, content_type, product_category")
                .eq("platform", norm_plat)
                .eq("content_type", c_type)
                .gt("views", 0)
                .order("posted_at", desc=True)
                .limit(100)
                .execute()
            )
            t2_data = t2_own.data or []
            if len(t2_data) >= 5:
                own_post_views = [int(r["views"]) for r in t2_data if r.get("views")]
                matched_own_posts = t2_data
                own_match_tier = "content_type"
            else:
                # Tier 3: platform_only
                t3_own = (
                    db.table("own_posts")
                    .select("id, views, posted_at, content_type, product_category")
                    .eq("platform", norm_plat)
                    .gt("views", 0)
                    .order("posted_at", desc=True)
                    .limit(100)
                    .execute()
                )
                t3_data = t3_own.data or []
                if len(t3_data) >= 5:
                    own_post_views = [int(r["views"]) for r in t3_data if r.get("views")]
                    matched_own_posts = t3_data
                    own_match_tier = "platform_only"
                else:
                    own_post_views = list(DEFAULT_OWN_VIEWS)
                    matched_own_posts = []
                    own_match_tier = "fallback_pool"

        # Competitor Tier 1: product_category + content_type
        t1_comp = (
            db.table("competitor_posts")
            .select("id, views, posted_at, content_type, product_category")
            .eq("platform", norm_plat)
            .eq("content_type", c_type)
            .eq("product_category", p_cat)
            .gt("views", 0)
            .order("posted_at", desc=True)
            .limit(100)
            .execute()
        )
        t1_cdata = t1_comp.data or []
        if len(t1_cdata) >= 3:
            competitor_post_views = [int(r["views"]) for r in t1_cdata if r.get("views")]
            matched_comp_posts = t1_cdata
            competitor_match_tier = "product_category+content_type"
        else:
            # Competitor Tier 2: content_type
            t2_comp = (
                db.table("competitor_posts")
                .select("id, views, posted_at, content_type, product_category")
                .eq("platform", norm_plat)
                .eq("content_type", c_type)
                .gt("views", 0)
                .order("posted_at", desc=True)
                .limit(100)
                .execute()
            )
            t2_cdata = t2_comp.data or []
            if len(t2_cdata) >= 3:
                competitor_post_views = [int(r["views"]) for r in t2_cdata if r.get("views")]
                matched_comp_posts = t2_cdata
                competitor_match_tier = "content_type"
            else:
                # Competitor Tier 3: platform_only
                t3_comp = (
                    db.table("competitor_posts")
                    .select("id, views, posted_at, content_type, product_category")
                    .eq("platform", norm_plat)
                    .gt("views", 0)
                    .order("posted_at", desc=True)
                    .limit(100)
                    .execute()
                )
                t3_cdata = t3_comp.data or []
                if len(t3_cdata) >= 3:
                    competitor_post_views = [int(r["views"]) for r in t3_cdata if r.get("views")]
                    matched_comp_posts = t3_cdata
                    competitor_match_tier = "platform_only"
                else:
                    competitor_post_views = list(DEFAULT_COMPETITOR_VIEWS)
                    matched_comp_posts = []
                    competitor_match_tier = "fallback_pool"

    except Exception as e:
        logger.warning("Error fetching comparable pools: %s", e)

    return ComparablePoolsResult(
        own_post_views=own_post_views,
        competitor_post_views=competitor_post_views,
        matched_own_posts=matched_own_posts,
        matched_comp_posts=matched_comp_posts,
        own_match_tier=own_match_tier,
        competitor_match_tier=competitor_match_tier,
    )
