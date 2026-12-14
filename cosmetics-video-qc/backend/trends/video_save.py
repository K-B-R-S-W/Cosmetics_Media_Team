"""Save a playable copy of one shortlisted video.

The download is a charged Apify add-on: the same TikTok actor, run for a single
``postURLs`` entry with ``shouldDownloadVideos`` on, writes the MP4 to a named
Key-Value store. We copy it to ``trends/videos/<video_id>.mp4`` and discard the
Apify copy; the stored object is what the Shortlist plays.

Files over ``MAX_VIDEO_BYTES`` are rejected before they are stored. Nothing here
deletes a ``trend_items`` row: expiry removes the object only.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Callable
from urllib.parse import urlsplit

from trends.constants import (
    ACTOR_ID,
    HARD_CAP_DAYS,
    MAX_VIDEO_BYTES,
    PLAY_RESET_DAYS,
    SHORTLIST_WINDOW_DAYS,
    VIDEO_PREFIX,
    WORKLOAD,
)

logger = logging.getLogger("trends.video_save")

VIDEO_CONTENT_TYPES = ("video/mp4", "video/quicktime", "video/webm")


def video_key(video_id: str) -> str:
    # "instagram:ABC" -> "instagram_ABC": a colon is legal in an S3 key but awkward in
    # URLs and tools, and the id's namespace is still readable.
    safe = "".join(ch if (ch.isalnum() or ch in "-_.") else "_" for ch in str(video_id))
    return f"{VIDEO_PREFIX}{safe}.mp4"


def build_input(video_url: str) -> dict:
    """One video URL, downloads on. Pinned by a unit test."""
    return {
        "postURLs": [video_url],
        "resultsPerPage": 1,
        "shouldDownloadVideos": True,
        "shouldDownloadCovers": False,
        "shouldDownloadSlideshowImages": False,
        "commentsPerPost": 0,
    }


def expires_after_shortlist(shortlisted_at: datetime) -> datetime:
    """30 days after shortlisting, never past the 60-day hard cap."""
    shortlisted = shortlisted_at.astimezone(timezone.utc)
    candidate = shortlisted + timedelta(days=SHORTLIST_WINDOW_DAYS)
    hard_cap = shortlisted + timedelta(days=HARD_CAP_DAYS)
    return min(candidate, hard_cap)


def expires_after_play(shortlisted_at: datetime, now: datetime) -> datetime:
    """A play resets to 30 days from now, still capped at shortlist + 60 days."""
    hard_cap = shortlisted_at.astimezone(timezone.utc) + timedelta(days=HARD_CAP_DAYS)
    candidate = now.astimezone(timezone.utc) + timedelta(days=PLAY_RESET_DAYS)
    return min(candidate, hard_cap)


def _kv_item_bytes(client, store_id_or_name: str | None, key: str) -> tuple[bytes, str] | None:
    """Read one stored file from the actor's Key-Value store."""
    if not store_id_or_name:
        return None
    try:
        record = client.key_value_store(store_id_or_name).get_record(key)
        data = getattr(record, "value", None)
        content_type = getattr(record, "content_type", None) or "video/mp4"
        if isinstance(data, (bytes, bytearray)):
            return bytes(data), str(content_type)
        if data is None:
            return None
        # The client may return a stream; read it defensively.
        body = getattr(record, "read", None)
        if callable(body):
            return bytes(record.read()), str(content_type)
        return None
    except Exception as exc:  # noqa: BLE001 - surfaced as a failed save
        logger.warning("Video KV read failed: %s", type(exc).__name__)
        return None


def _kv_key_candidates(items: list[dict]) -> list[str]:
    """The KV keys the actor may have written, most specific first."""
    candidates: list[str] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        for key in ("videoKvStoreKey", "videoKey", "downloadKey", "key"):
            value = str(item.get(key) or "").strip()
            if value:
                candidates.append(value)
    # The actor's documented convention is the bare media id.
    for item in items:
        if isinstance(item, dict):
            for key in ("id", "videoId"):
                value = str(item.get(key) or "").strip()
                if value:
                    candidates.append(value)
                    candidates.append(f"{value}.mp4")
    seen: list[str] = []
    for candidate in candidates:
        if candidate not in seen:
            seen.append(candidate)
    return seen


def download_video(
    video_url: str,
    *,
    caller: Callable[..., Any] | None = None,
    store_bytes: Callable[[bytes, str, str], str | None] | None = None,
    video_id: str,
) -> dict:
    """Fetch and store one video. Returns {ok, key, bytes, cost_usd, reason}.

    Never raises: a shortlist request returns instantly and the caller shows the
    failure with a Retry action.
    """
    run_meta: dict[str, Any] = {}
    items: list[dict] = []
    payload = build_input(video_url)

    if caller is None:
        from competitors.apify_client import _call_actor_with_failover

        def caller(payload: dict, meta: dict) -> list[dict]:  # type: ignore[misc]
            return _call_actor_with_failover(WORKLOAD, ACTOR_ID, payload, meta)

        try:
            items = caller(payload, run_meta)
        except Exception as exc:  # noqa: BLE001 - reported as a failed save
            logger.warning("Video actor failed: %s", type(exc).__name__)
            return {"ok": False, "reason": "actor_failed", "cost_usd": run_meta.get("cost_usd")}
    else:
        try:
            items = caller(payload, run_meta)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Video actor failed (injected): %s", type(exc).__name__)
            return {"ok": False, "reason": "actor_failed", "cost_usd": run_meta.get("cost_usd")}

    if not items:
        return {"ok": False, "reason": "no_item", "cost_usd": run_meta.get("cost_usd")}

    # The actor publishes a direct link on ``downloadAddr``/``playAddr`` when it can,
    # and always lists the downloaded file in ``mediaUrls`` (an authenticated
    # api.apify.com Key-Value URL when shouldDownloadVideos is on).
    media_url = None
    for item in items:
        if not isinstance(item, dict):
            continue
        for key in ("downloadAddr", "playAddr"):
            value = str(item.get(key) or "").strip()
            if value.startswith("http"):
                media_url = value
                break
        if media_url:
            break
        for candidate in item.get("mediaUrls") or []:
            text = str(candidate or "").strip()
            if text.startswith("http"):
                media_url = text
                break
        if media_url:
            break

    data: bytes | None = None
    content_type = "video/mp4"
    if media_url:
        fetched = _fetch_media(media_url)
        if fetched:
            data, content_type = fetched
    if data is None:
        # No direct link and no mediaUrls entry on the item: nothing to store.
        return {"ok": False, "reason": "no_media", "cost_usd": run_meta.get("cost_usd")}
    if len(data) > MAX_VIDEO_BYTES:
        logger.warning("Video rejected: %s bytes exceeds the %s cap", len(data), MAX_VIDEO_BYTES)
        return {"ok": False, "reason": "too_large", "cost_usd": run_meta.get("cost_usd")}
    if content_type not in VIDEO_CONTENT_TYPES:
        return {"ok": False, "reason": "not_video", "cost_usd": run_meta.get("cost_usd")}

    put = store_bytes or _default_store
    key = put(data, video_key(video_id), content_type)
    if not key:
        return {"ok": False, "reason": "store_failed", "cost_usd": run_meta.get("cost_usd")}
    return {
        "ok": True,
        "key": key,
        "bytes": len(data),
        "cost_usd": run_meta.get("cost_usd"),
    }


APIFY_API_HOST = "api.apify.com"
MAX_MEDIA_REDIRECTS = 5


def _is_apify_api_url(url: str) -> bool:
    """True only for https://api.apify.com/... — a parsed check, never a substring.

    `https://evil.example/?x=api.apify.com`, `https://api.apify.com.evil.example`
    and `http://api.apify.com` are all False, so none of them can receive the token.
    """
    try:
        parsed = urlsplit(str(url or ""))
    except ValueError:
        return False
    if parsed.scheme != "https":
        return False
    host = (parsed.hostname or "").lower()
    return host == APIFY_API_HOST


def _auth_headers_for(url: str) -> dict[str, str]:
    """The Authorization header for this hop, or {} — decided per hop."""
    if not _is_apify_api_url(url):
        return {}
    from competitors.apify_client import _get_tokens

    token, _ = _get_tokens(WORKLOAD)
    if not token:
        logger.warning("Video fetch needs the trends token, which is not set")
        return {}
    # The token value is never logged anywhere in this module.
    return {"Authorization": f"Bearer {token}"}


def _fetch_media(url: str) -> tuple[bytes, str] | None:
    """Fetch the video bytes, following redirects manually.

    With ``shouldDownloadVideos`` the actor stores the file in a Key-Value store and
    publishes an ``api.apify.com`` URL in ``mediaUrls``; that host requires the same
    bearer token the actor run used. A plain CDN URL is fetched without one.

    Redirects are followed by hand rather than by httpx because httpx keeps
    ``Authorization`` across an http -> https redirect, which would hand the token to
    whatever host the redirect names. Here the header is recomputed for every hop
    from the parsed URL, so it can only ever go to https://api.apify.com.
    """
    import httpx

    current = str(url or "")
    try:
        with httpx.Client(timeout=90.0, follow_redirects=False) as client:
            for _ in range(MAX_MEDIA_REDIRECTS + 1):
                if not current:
                    return None
                headers = _auth_headers_for(current)
                if _is_apify_api_url(current) and not headers:
                    # An Apify Key-Value file always needs the token; without it the
                    # request can only 401, so do not send it unauthenticated.
                    return None
                response = client.get(current, headers=headers)
                if response.is_redirect:
                    location = response.headers.get("location")
                    if not location:
                        return None
                    current = str(response.url.join(location))
                    continue
                if response.status_code >= 400:
                    logger.warning("Video fetch status %s", response.status_code)
                    return None
                content_type = (
                    (response.headers.get("content-type") or "").split(";")[0].strip().lower()
                )
                return response.content, content_type or "video/mp4"
        logger.warning("Video fetch exceeded the redirect limit")
        return None
    except Exception as exc:  # noqa: BLE001 - reported as a failed save
        logger.warning("Video fetch failed: %s", type(exc).__name__)
        return None


def _default_store(data: bytes, key: str, content_type: str) -> str | None:
    from storage import s3

    if not s3.is_configured():
        return None
    try:
        return s3.upload_bytes(data, key, content_type)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Video store failed: %s", type(exc).__name__)
        return None


def delete_video_object(key: str) -> bool:
    """Delete ONLY a trends/videos/ object. Any other key is refused.

    This is the single deletion the owner approved. Rows are never deleted.
    """
    if not str(key or "").startswith(VIDEO_PREFIX):
        logger.warning("Refused to delete a non-trends/videos key")
        return False
    from storage import s3

    if not s3.is_configured():
        return False
    try:
        s3.delete(key)
        return True
    except Exception as exc:  # noqa: BLE001 - cleanup must not crash the sweep
        logger.warning("Video delete failed: %s", type(exc).__name__)
        return False


__all__ = [
    "MAX_VIDEO_BYTES",
    "build_input",
    "delete_video_object",
    "download_video",
    "expires_after_play",
    "expires_after_shortlist",
    "video_key",
]
