"""P15 — map the real refresh-actor rows back to our posts, per platform.

PURE: no network, no database. Every rule here was verified against the real output samples
in ``backend/data/scratch/refresh_sample_<platform>.json`` AND against what our own
scrapers stored for the same posts, so the definitions do not drift:

Instagram
    match ``code`` == the shortcode in our ``post_url`` (``/p/CODE/`` or ``/reel/CODE/``);
    views = ``metrics.ig_play_count`` (NOT ``play_count``: one reel carries 3801 there and
    2882 in ``ig_play_count``, and our stored 2879 matches ``ig_play_count``);
    shares = NULL when ``metrics_availability.share_count`` is not available.

Facebook
    match ``contentId`` == the reel/video id in our URL (``contentUrl`` is rewritten by the
    actor, ``inputUrl`` is an exact echo and is only a fallback);
    views = ``plays`` (NOT ``views``: our stored 9300 playCountRounded matches plays 9597,
    while the actor's ``views`` is a different, smaller counter 3515);
    likes falls back to ``reactions`` only when ``likes`` is missing.

TikTok
    match ``id``, then ``submittedVideoUrl``; slideshows are normal rows.

A post whose row is missing gets NO snapshot (it is logged by the caller): a missing row
must never become a 0.
"""

from __future__ import annotations

import re

PLATFORMS = ("instagram", "facebook", "tiktok")
COUNTER_FIELDS = ("views", "likes", "comments", "shares", "saves")

EXACT = "exact"
COMPACT_ROUNDED = "compact_rounded"
EXACT_OR_DISPLAYED = "exact_or_displayed"

_SHORTCODE = re.compile(r"/(?:p|reel|reels|tv)/([A-Za-z0-9_-]+)")
_FB_CONTENT = re.compile(r"/(?:reel|reels|videos?)/(\d+)")


def _count(value) -> int | None:
    """A public count, or None. Booleans, negatives and junk are unknown, never 0."""
    if value is None or isinstance(value, bool):
        return None
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if number >= 0 else None


def _status_map(row: dict) -> dict[str, dict]:
    out = {}
    for entry in row.get("contentMetricStatus") or []:
        if isinstance(entry, dict) and entry.get("metric"):
            out[str(entry["metric"])] = entry
    return out


# ------------------------------------------------------------------- matching ---

def post_key(platform: str, post_url: str) -> str | None:
    """The identity our post_url shares with the actor output."""
    url = str(post_url or "")
    if not url:
        return None
    if platform == "instagram":
        match = _SHORTCODE.search(url)
        return match.group(1) if match else None
    if platform == "facebook":
        match = _FB_CONTENT.search(url)
        return match.group(1) if match else None
    if platform == "tiktok":
        match = re.search(r"/video/(\d+)", url)
        return match.group(1) if match else None
    return None


def row_key(platform: str, row: dict) -> str | None:
    """The identity an actor row carries."""
    if platform == "instagram":
        return str(row.get("code") or "") or None
    if platform == "facebook":
        return str(row.get("contentId") or row.get("reelId") or row.get("videoId") or "") or None
    if platform == "tiktok":
        return str(row.get("id") or "") or None
    return None


def index_rows(platform: str, rows: list[dict]) -> dict[str, dict]:
    """Row lookup by identity, with the documented fallbacks."""
    by_key: dict[str, dict] = {}
    for row in rows or []:
        key = row_key(platform, row)
        if key:
            by_key[key] = row
    if platform == "tiktok":
        # Fallback: the URL we submitted, when the row has no usable id.
        for row in rows or []:
            url = str(row.get("submittedVideoUrl") or "")
            key = post_key("tiktok", url)
            if key and key not in by_key:
                by_key[key] = row
    return by_key


def match_posts(platform: str, posts: list[dict], rows: list[dict]) -> dict:
    """Pair our posts with the actor rows: {matched: [(post, row)], missing: [post]}."""
    by_key = index_rows(platform, rows)
    matched = []
    missing = []
    for post in posts or []:
        key = post_key(platform, post.get("post_url"))
        row = by_key.get(key) if key else None
        if row is None and platform == "facebook":
            # Exact echo of the URL we asked for; the actor rewrites contentUrl, not this.
            for candidate in rows or []:
                if str(candidate.get("inputUrl") or "") == str(post.get("post_url") or ""):
                    row = candidate
                    break
        if row is None:
            missing.append(post)
        else:
            matched.append((post, row))
    return {"matched": matched, "missing": missing}


# -------------------------------------------------------------------- mapping ---

def map_instagram(row: dict) -> dict:
    metrics = row.get("metrics") or {}
    availability = row.get("metrics_availability") or {}
    share_available = str(availability.get("share_count") or "available") == "available"
    precision = {
        "views": EXACT,
        "likes": EXACT,
        "comments": EXACT,
        "saves": EXACT,
        "shares": EXACT if share_available else None,
    }
    return {
        "views": _count(metrics.get("ig_play_count")),
        "likes": _count(metrics.get("like_count")),
        "comments": _count(metrics.get("comment_count")),
        "shares": _count(metrics.get("share_count")) if share_available else None,
        "saves": _count(metrics.get("save_count")),
        # This actor returns no follower count.
        "followers": None,
        "precision": {key: value for key, value in precision.items() if value},
        "raw": {
            "play_count": _count(metrics.get("play_count")),
            "repost_count": _count(metrics.get("repost_count")),
            "share_count_status": availability.get("share_count"),
        },
    }


def map_facebook(row: dict) -> dict:
    status = _status_map(row)
    status_name = str(row.get("status") or "").lower()
    if status_name == "resolved_no_public_metrics":
        return {"views": None, "likes": None, "comments": None, "shares": None, "saves": None,
                "followers": _count(row.get("profileFollowers")), "precision": {}, "raw": {"status": row.get("status")}}

    likes = _count(row.get("likes"))
    if likes is None:
        likes = _count(row.get("reactions"))
    plays = status.get("plays") or {}
    shares_status = status.get("shares") or {}
    precision = {
        "views": str(plays.get("precision") or EXACT),
        "likes": str((status.get("likes") or {}).get("precision") or EXACT),
        "comments": str((status.get("comments") or {}).get("precision") or EXACT),
        "shares": str(shares_status.get("precision") or EXACT),
    }
    if str(shares_status.get("status") or "present") != "present":
        precision["shares"] = EXACT_OR_DISPLAYED
    return {
        # plays, not the actor's much smaller "views" counter.
        "views": _count(row.get("plays")),
        "likes": likes,
        "comments": _count(row.get("comments")),
        "shares": _count(row.get("shares")),
        "saves": None,
        "followers": _count(row.get("profileFollowers")),
        "precision": {key: value for key, value in precision.items() if value},
        # The actor's own "views" is a different counter: kept for comparison only.
        "raw": {"video_views": _count(row.get("views")), "status": row.get("status")},
    }


def map_tiktok(row: dict) -> dict:
    author = row.get("authorMeta") or {}
    return {
        "views": _count(row.get("playCount")),
        "likes": _count(row.get("diggCount")),
        "comments": _count(row.get("commentCount")),
        "shares": _count(row.get("shareCount")),
        "saves": _count(row.get("collectCount")),
        "followers": _count(author.get("fans")),
        "precision": {"views": EXACT, "likes": EXACT, "comments": EXACT, "shares": EXACT, "saves": EXACT},
        "raw": {"repost_count": _count(row.get("repostCount")), "is_slideshow": bool(row.get("isSlideshow"))},
    }


MAPPERS = {"instagram": map_instagram, "facebook": map_facebook, "tiktok": map_tiktok}


def map_row(platform: str, row: dict) -> dict:
    mapper = MAPPERS.get(platform)
    if mapper is None:
        raise ValueError(f"No refresh mapping for platform {platform}")
    return mapper(row)


def is_empty(mapped: dict) -> bool:
    """True when the row reported no usable count at all (nothing worth a snapshot)."""
    return all(mapped.get(field) is None for field in COUNTER_FIELDS)
