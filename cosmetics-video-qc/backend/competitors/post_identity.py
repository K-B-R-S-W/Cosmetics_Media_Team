"""Stable external ids and media-type helpers (RUN 2 / W7).

Instagram rows used a fresh ``uuid4`` as the primary key, so the same post fetched
by two runs could not be recognised by id; dedup relied on exact URL matching,
which fails for ``/reel/`` vs ``/reels/`` and for a missing shortcode.

This module derives a stable external id from the platform's own identifier (the
Instagram shortcode, else the canonical URL) and classifies the media type. It is
pure: no network, no DB.
"""

from __future__ import annotations

import hashlib
import re
from typing import Any

_SHORTCODE = re.compile(r"instagram\.com/(?:p|reel|reels|tv)/([A-Za-z0-9_-]+)", re.I)
_TIKTOK_ID = re.compile(r"tiktok\.com/@[^/]+/video/(\d+)", re.I)

# Media types that have no view metric; growth uses likes + comments for these.
NON_VIDEO_MEDIA_TYPES = frozenset({"photo", "carousel", "post"})


def instagram_shortcode(item: dict[str, Any]) -> str | None:
    """The shortcode from the item, else parsed from its URL."""
    for key in ("shortCode", "shortcode", "code"):
        value = str(item.get(key) or "").strip()
        if value:
            return value
    url = str(item.get("url") or "")
    match = _SHORTCODE.search(url)
    return match.group(1) if match else None


def external_id(platform: str, item: dict[str, Any]) -> str | None:
    """A stable id for the post, or None when the platform gave nothing usable.

    Instagram prefers the shortcode. Everything else falls back to the TikTok
    numeric video id, then to a hash of the canonical URL. A None result means the
    caller must keep its own generated id: an id derived from nothing would be
    shared by two different posts.
    """
    name = str(platform or "").strip().lower()
    if name == "instagram":
        code = instagram_shortcode(item)
        if code:
            return f"instagram:{code}"
    if name == "tiktok":
        match = _TIKTOK_ID.search(str(item.get("url") or item.get("webVideoUrl") or ""))
        if match:
            return f"tiktok:{match.group(1)}"
        for key in ("id", "awemeId"):
            value = str(item.get(key) or "").strip()
            if value:
                return f"tiktok:{value}"
    url = canonical_post_url(str(item.get("url") or item.get("postUrl") or ""))
    if url:
        digest = hashlib.sha256(url.encode("utf-8")).hexdigest()[:24]
        return f"{name or 'post'}:url:{digest}"
    return None


def canonical_post_url(url: str) -> str:
    """Normalise the URL variants that point at the same post."""
    value = str(url or "").strip()
    if not value:
        return ""
    value = re.sub(r"^http://", "https://", value)
    value = re.sub(r"instagram\.com/reels?/", "instagram.com/reel/", value, flags=re.I)
    value = value.split("?", 1)[0].split("#", 1)[0]
    if value.endswith("/") and value.count("/") > 3:
        value = value.rstrip("/")
    return value


def counts_for_growth(media_type: Any, views: Any, likes: Any, comments: Any) -> int | None:
    """The engagement number a media type contributes to growth and leaderboards.

    Video keeps its views. A photo, carousel or generic post has no view metric, so
    it counts likes + comments; treating those as 0 views silently depressed an
    image-heavy account's apparent performance.
    """
    kind = str(media_type or "").strip().lower()
    if kind in NON_VIDEO_MEDIA_TYPES:
        parts = [value for value in (likes, comments) if isinstance(value, (int, float))]
        return int(sum(parts)) if parts else None
    return int(views) if isinstance(views, (int, float)) else None


def has_view_metric(media_type: Any) -> bool:
    return str(media_type or "").strip().lower() not in NON_VIDEO_MEDIA_TYPES
