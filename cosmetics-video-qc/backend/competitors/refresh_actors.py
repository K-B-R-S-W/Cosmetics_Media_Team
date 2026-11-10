"""P15 — the REAL per-platform actors behind the watchlist refresh.

One run per platform, batching every watchlist URL of that platform (the Instagram actor
charges a start fee per run). A failure on one platform never stops the others.

Caps, read from env on every call:
    POST_REFRESH_MAX_ITEMS   posts re-read at most (default 30)
    POST_REFRESH_MAX_USD     hard spend cap in USD (default 0.25)
    POST_REFRESH_TIMEOUT_SEC actor timeout in seconds (default 120)

A platform whose estimate would not fit in the remaining budget is REFUSED (status
"refused_cap") instead of being started and stopped halfway.
"""

from __future__ import annotations

import logging
import os

logger = logging.getLogger(__name__)

PLATFORMS = ("instagram", "facebook", "tiktok")
USD_PER_POST = {"instagram": 0.0015, "facebook": 0.002, "tiktok": 0.005}


def _env(name: str, default: str) -> str:
    value = str(os.getenv(name, "") or "").strip()
    return value or default


def actor_for(platform: str) -> str:
    """The configured actor id, with the documented default."""
    from competitors.apify_client import refresh_actor_for

    return refresh_actor_for(platform)


def run_input(platform: str, urls: list[str], *, timeout_sec: int) -> dict:
    """The exact input shape that ran successfully for each actor."""
    if platform == "instagram":
        return {"postUrls": urls}
    if platform == "facebook":
        return {
            "mode": "knownUrls",
            "startUrls": urls,
            "includeAuthorProfileMetrics": True,
            "includeFailedRows": True,
            "maxConcurrency": 3,
            "requestTimeoutSecs": min(int(timeout_sec), 20),
        }
    if platform == "tiktok":
        return {
            "postURLs": urls,
            "resultsPerPage": 3,
            "shouldDownloadVideos": False,
            "shouldDownloadCovers": False,
            "shouldDownloadSlideshowImages": False,
            "commentsPerPost": 0,
        }
    raise ValueError(f"No refresh actor for platform {platform}")


def plan(posts: list[dict], *, max_items: int, max_usd: float) -> dict:
    """Group the watchlist by platform and check each platform against the budget.

    Platforms are planned in order; each one's estimate is charged against what is LEFT,
    so the caps add up across platforms instead of each getting the full budget.
    """
    by_platform: dict[str, list[dict]] = {}
    for post in posts or []:
        platform = str(post.get("platform") or "").lower()
        if platform in PLATFORMS:
            by_platform.setdefault(platform, []).append(post)

    remaining = float(max_usd)
    planned = []
    # Most expensive platform first, so a cheap one cannot spend the budget the costly one
    # needs (the plan is presented back in the canonical platform order).
    for platform in sorted(PLATFORMS, key=lambda key: -USD_PER_POST[key]):
        batch = by_platform.get(platform) or []
        if not batch:
            continue
        batch = batch[:max_items]
        estimate = round(len(batch) * USD_PER_POST[platform], 4)
        fits = estimate <= remaining
        planned.append({
            "platform": platform,
            "posts": batch,
            "estimate_usd": estimate,
            "status": "planned" if fits else "refused_cap",
        })
        if fits:
            remaining = round(remaining - estimate, 4)
    planned.sort(key=lambda entry: PLATFORMS.index(entry["platform"]))
    return {"platforms": planned, "max_items": max_items, "max_usd": max_usd}


def fetch_platform(platform: str, posts: list[dict], *, timeout_sec: int, caller=None) -> dict:
    """Run the actor once for this platform. Never raises: returns a per-platform status."""
    urls = [str(post.get("post_url")) for post in posts if post.get("post_url")]
    actor = actor_for(platform)
    if not urls:
        return {"platform": platform, "actor": actor, "status": "skipped", "rows": [], "cost_usd": None, "items": 0}
    try:
        # The shared failover helper already handles tokens/quotas; the run input carries the
        # actor's own timeout so a slow run stops instead of hanging this phase.
        call = caller or _call_actor()
        run_meta: dict = {}
        rows = call(platform, actor, run_input(platform, urls, timeout_sec=timeout_sec), run_meta)
        cost = run_meta.get("cost_usd")
        return {
            "platform": platform,
            "actor": actor,
            "status": "ok",
            "rows": list(rows or []),
            "cost_usd": float(cost) if cost is not None else None,
            "items": int(run_meta.get("items") or len(rows or [])),
        }
    except Exception as exc:  # noqa: BLE001 - one platform must not stop the others
        logger.warning("Refresh actor failed for %s: %s", platform, type(exc).__name__)
        return {
            "platform": platform,
            "actor": actor,
            "status": "failed",
            "error": f"{type(exc).__name__}: {str(exc)[:300]}",
            "rows": [],
            "cost_usd": None,
            "items": 0,
        }


def _call_actor():
    from competitors.apify_client import _call_actor_with_failover

    def call(platform: str, actor: str, payload: dict, run_meta: dict):
        return _call_actor_with_failover(platform, actor, payload, run_meta)

    return call
