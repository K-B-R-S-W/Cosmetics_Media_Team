"""Cover cache for Trends.

TikTok's image URLs expire in hours, so every kept item gets its poster downloaded
once at scan time, downscaled to the same 400 KB / 720 px cap the competitor preview
cache uses, and stored under ``trends/covers/<video_id>.<ext>``. The durable value
is the key; the presigned URL is re-issued on every read.

This mirrors ``competitors/preview_cache.py`` exactly (same cap, same Pillow
downscale, same never-raise contract). It is the documented exception to the
"the server never fetches or stores images" rule, which is about Product Intel
store photos and already has this precedent.
"""

from __future__ import annotations

import io
import logging
from typing import Callable

logger = logging.getLogger("trends.covers")

MAX_COVER_BYTES = 400_000
COVER_TIMEOUT_SEC = 10.0
COVER_LONG_SIDE = 720
JPEG_QUALITY = 80
ALLOWED_CONTENT_TYPES = ("image/jpeg", "image/png", "image/webp", "image/jpg")
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)

COVER_PREFIX = "trends/covers/"


def cover_key(video_id: str, url: str) -> str:
    """A stable key: the video id, with an extension from the URL or the type."""
    lowered = (url or "").lower()
    if ".png" in lowered:
        extension = ".png"
    elif ".webp" in lowered:
        extension = ".webp"
    else:
        extension = ".jpg"
    return f"{COVER_PREFIX}{video_id}{extension}"


def _downscale(data: bytes, content_type: str) -> tuple[bytes, str] | None:
    """Re-encode an over-cap image as a small JPEG; None when it cannot be reduced."""
    try:
        from PIL import Image

        with Image.open(io.BytesIO(data)) as image:
            if image.mode in ("RGBA", "LA") or (
                image.mode == "P" and "transparency" in image.info
            ):
                rgba = image.convert("RGBA")
                background = Image.new("RGB", rgba.size, (255, 255, 255))
                background.paste(rgba, mask=rgba.getchannel("A"))
                converted = background
            else:
                converted = image.convert("RGB")
            converted.thumbnail((COVER_LONG_SIDE, COVER_LONG_SIDE), Image.Resampling.LANCZOS)
            for quality in (JPEG_QUALITY, 70, 60):
                buffer = io.BytesIO()
                converted.save(buffer, format="JPEG", quality=quality, optimize=True)
                payload = buffer.getvalue()
                if len(payload) <= MAX_COVER_BYTES:
                    return payload, "image/jpeg"
        return None
    except Exception as exc:  # noqa: BLE001 - a scan must never fail on a cover
        logger.warning("Cover downscale failed: %s", type(exc).__name__)
        return None


def download_cover(url: str) -> tuple[bytes, str] | None:
    """GET an image; None on any failure. Retries a 5xx once, never a 4xx."""
    import time

    import httpx

    for attempt in range(2):
        try:
            with httpx.Client(
                timeout=COVER_TIMEOUT_SEC,
                follow_redirects=True,
                headers={"User-Agent": USER_AGENT, "Accept": "image/*,*/*;q=0.8"},
            ) as client:
                response = client.get(url)
            status = int(response.status_code)
            content_type = (response.headers.get("content-type") or "").split(";")[0].strip().lower()
            if status >= 500 and attempt == 0:
                time.sleep(0.5)
                continue
            if status >= 400 or content_type not in ALLOWED_CONTENT_TYPES:
                logger.info("Cover skipped: status=%s content_type=%s", status, content_type or "unknown")
                return None
            data = response.content
            if not data:
                return None
            if len(data) > MAX_COVER_BYTES:
                return _downscale(data, content_type)
            return data, content_type
        except Exception as exc:  # noqa: BLE001 - never raise into the scan
            if attempt == 0:
                continue
            logger.warning("Cover download failed: %s", type(exc).__name__)
            return None
    return None


def _store(data: bytes, key: str, content_type: str) -> str | None:
    from storage import s3

    if not s3.is_configured():
        return None
    try:
        return s3.upload_bytes(data, key, content_type)
    except Exception as exc:  # noqa: BLE001 - storage trouble must not fail a scan
        logger.warning("Cover store failed: %s", type(exc).__name__)
        return None


def cache_cover(
    video_id: str,
    url: str | None,
    *,
    download: Callable[[str], tuple[bytes, str] | None] | None = None,
    store: Callable[[bytes, str, str], str | None] | None = None,
) -> str | None:
    """Download and store one cover. Returns the key, or None on any failure."""
    if not url:
        return None
    fetch = download or download_cover
    put = store or _store
    if store is None:
        from storage import s3

        if not s3.is_configured():
            return None
    try:
        fetched = fetch(url)
        if not fetched:
            return None
        data, content_type = fetched
        if not data:
            return None
        key = cover_key(video_id, url)
        return put(data, key, content_type)
    except Exception as exc:  # noqa: BLE001 - never raise into the scan
        logger.warning("Cover cache skipped for %s: %s", video_id, type(exc).__name__)
        return None


__all__ = ["COVER_PREFIX", "MAX_COVER_BYTES", "cache_cover", "cover_key", "download_cover"]
