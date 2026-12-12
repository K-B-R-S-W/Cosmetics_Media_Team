"""Channel subscriber count from the official YouTube Data API v3 (no Apify spend).

``channels.list?part=statistics`` costs 1 quota unit (10,000 units/day are free). The
result has the same shape as ``apify_client.fetch_youtube_channel_stats`` so the profile
capture stores it in ``competitor_profile_snapshots.followers`` unchanged.

Returns ``None`` whenever the API cannot answer (no key, unsupported link form, HTTP
error, quota exhausted, channel not found), so the caller falls back to the Apify actor.
The API key is never logged or put in an error message.
"""

from __future__ import annotations

import logging
import re
from urllib.parse import unquote, urlparse

import requests

from config.provider_settings import resolve_provider_value

logger = logging.getLogger("competitors.youtube_channel_api")

CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels"
_CHANNEL_ID = re.compile(r"^UC[0-9A-Za-z_-]{20,}$")
_TIMEOUT_SEC = 15


def _lookup_param(account: str) -> dict | None:
    """The channels.list selector for a link, @handle or UC id; None if not resolvable."""
    text = str(account or "").strip()
    if not text:
        return None
    if _CHANNEL_ID.match(text):
        return {"id": text}
    if text.startswith("@"):
        return {"forHandle": text}
    if text.startswith("http"):
        parts = [unquote(part) for part in urlparse(text).path.split("/") if part]
        if not parts:
            return None
        head = parts[0]
        if head.startswith("@"):
            return {"forHandle": head}
        if head == "channel" and len(parts) > 1 and _CHANNEL_ID.match(parts[1]):
            return {"id": parts[1]}
        if head == "user" and len(parts) > 1:
            return {"forUsername": parts[1]}
        if head == "c" and len(parts) > 1:
            return {"forHandle": f"@{parts[1]}"}
        if len(parts) == 1:
            # youtube.com/<name>: a custom URL, which is normally also the @handle.
            return {"forHandle": f"@{head}"}
        return None
    return {"forHandle": f"@{text.lstrip('@')}"}


def api_key() -> str:
    return resolve_provider_value("YOUTUBE_API_KEY")


def fetch_channel_stats_api(account: str, *, key: str | None = None, session=None) -> dict | None:
    """Subscribers and video count for one channel, or None to fall back."""
    key = (key if key is not None else api_key()).strip()
    if not key:
        return None
    selector = _lookup_param(account)
    if not selector:
        return None
    getter = (session or requests).get
    try:
        response = getter(
            CHANNELS_URL,
            params={"part": "statistics", "key": key, **selector},
            timeout=_TIMEOUT_SEC,
        )
        if response.status_code != 200:
            # Status code only: the body/URL may echo the key.
            logger.warning("YouTube Data API channels.list returned HTTP %s", response.status_code)
            return None
        items = (response.json() or {}).get("items") or []
    except Exception as exc:
        logger.warning("YouTube Data API channels.list failed: %s", type(exc).__name__)
        return None
    if not items:
        return None
    stats = (items[0] or {}).get("statistics") or {}
    video_count = _int_or_none(stats.get("videoCount"))
    if stats.get("hiddenSubscriberCount") or stats.get("subscriberCount") is None:
        return {
            "followers_count": None,
            "post_count": video_count,
            "reason": "the channel hides its subscriber count",
            "source": "youtube_data_api",
        }
    return {
        "followers_count": _int_or_none(stats.get("subscriberCount")),
        "following_count": None,
        "post_count": video_count,
        "likes_total": None,
        "source": "youtube_data_api",
        "raw_json": {"statistics": stats},
    }


def check_key(key: str, *, session=None) -> dict:
    """One 1-unit call used by the Settings 'Test key' button. Never echoes the key."""
    key = str(key or "").strip()
    if not key:
        return {"ok": False, "status": "missing", "message": "No YouTube API key is set."}
    getter = (session or requests).get
    try:
        response = getter(
            CHANNELS_URL,
            params={"part": "id", "forHandle": "@YouTube", "key": key},
            timeout=_TIMEOUT_SEC,
        )
    except Exception as exc:
        return {"ok": False, "status": "network", "message": f"Could not reach YouTube ({type(exc).__name__})."}
    if response.status_code == 200:
        return {"ok": True, "status": "ok", "message": "Key works (1 quota unit used)."}
    reason = ""
    try:
        errors = ((response.json() or {}).get("error") or {}).get("errors") or []
        reason = str((errors[0] or {}).get("reason") or "") if errors else ""
    except Exception:
        reason = ""
    if reason in {"quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded"}:
        return {"ok": False, "status": "quota", "message": "Key is valid but today's quota is used up."}
    if response.status_code in (400, 403):
        return {"ok": False, "status": "invalid", "message": "YouTube rejected the key (invalid, restricted, or API not enabled)."}
    return {"ok": False, "status": "error", "message": f"YouTube answered HTTP {response.status_code}."}


def _int_or_none(value) -> int | None:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if number >= 0 else None
