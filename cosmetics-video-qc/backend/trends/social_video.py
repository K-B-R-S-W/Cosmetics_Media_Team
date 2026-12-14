"""Save a playable copy of one shortlisted Instagram or Facebook reel.

Their video links are signed and expire quickly, so a reel shortlisted days after the
scan cannot reuse the link from the scan. Instead the single reel is looked up again
by its URL (a few thousandths of a dollar), the MP4 link on that fresh result is
fetched straight away, and the bytes go to ``trends/videos/`` with the same expiry as
a TikTok save.

Only links on Instagram's and Facebook's own CDN hosts are fetched, so a hostile or
corrupted actor result can never make the worker request an arbitrary URL.

Same return shape as ``video_save.download_video``: ``{ok, key, bytes, cost_usd,
reason}``. It never raises.
"""

from __future__ import annotations

import logging
from typing import Any, Callable
from urllib.parse import urlsplit

from trends.constants import (
    FACEBOOK_ACTOR_ID,  # noqa: F401 - documents the search actor; the lookup uses the reels actor
    INSTAGRAM_ACTOR_ID,
    MAX_VIDEO_BYTES,
    WORKLOAD,
)
from trends.video_save import VIDEO_CONTENT_TYPES, _default_store, video_key

logger = logging.getLogger("trends.social_video")

FACEBOOK_REELS_ACTOR_ID = "apify/facebook-reels-scraper"
# Second try for Instagram when the search actor gives no video link for a reel.
INSTAGRAM_REEL_ACTOR_ID = "apify/instagram-reel-scraper"
ALLOWED_HOST_SUFFIXES = {
    "instagram": (".cdninstagram.com", ".fbcdn.net"),
    "facebook": (".fbcdn.net", ".fbcdn.com"),
}
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)


def build_input(platform: str, link: str, *, actor: str | None = None) -> dict:
    """The one-reel lookup. Pinned by a unit test."""
    if actor == INSTAGRAM_REEL_ACTOR_ID:
        return {"username": [link], "resultsLimit": 1}
    if platform == "instagram":
        return {
            "reelUrls": [link],
            "includeVideoUrl": True,
            "includeDetails": False,
            "maxResults": 1,
        }
    return {"startUrls": [{"url": link}], "resultsLimit": 1}


def host_allowed(platform: str, url: str) -> bool:
    try:
        parsed = urlsplit(str(url or ""))
    except ValueError:
        return False
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not host:
        return False
    return any(host.endswith(suffix) for suffix in ALLOWED_HOST_SUFFIXES.get(platform, ()))


def _walk_urls(value: Any, path: str = ""):
    """Every (path, https-url) inside a nested actor item."""
    if isinstance(value, dict):
        for key, item in value.items():
            yield from _walk_urls(item, f"{path}.{key}")
    elif isinstance(value, list):
        for index, item in enumerate(value[:8]):
            yield from _walk_urls(item, f"{path}[{index}]")
    elif isinstance(value, str) and value.startswith("https://"):
        yield path.lower(), value


def media_urls(platform: str, items: list[dict]) -> list[str]:
    """Candidate MP4 links from the lookup result, best first (HD before SD)."""
    found: list[tuple[int, str]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        for path, url in _walk_urls(item):
            if any(bad in path for bad in ("thumb", "image", "avatar", "picture", "album", "cover")):
                continue
            if not host_allowed(platform, url):
                continue
            if platform == "instagram" and path.endswith(".videourl"):
                found.append((0, url))
            elif "native_hd_url" in path or "hd_src" in path:
                found.append((0, url))
            elif "native_sd_url" in path or "sd_src" in path:
                found.append((1, url))
    ordered: list[str] = []
    for _rank, url in sorted(found, key=lambda pair: pair[0]):
        if url not in ordered:
            ordered.append(url)
    return ordered


def _fetch(platform: str, url: str) -> tuple[bytes, str] | None:
    if not host_allowed(platform, url):
        return None
    import httpx

    try:
        with httpx.Client(timeout=90.0, follow_redirects=False,
                          headers={"User-Agent": USER_AGENT, "Accept": "*/*"}) as client:
            current = url
            for _ in range(4):
                if not host_allowed(platform, current):
                    return None
                with client.stream("GET", current) as response:
                    if response.is_redirect:
                        current = response.headers.get("location") or ""
                        continue
                    if response.status_code != 200:
                        return None
                    content_type = (response.headers.get("content-type") or "").split(";")[0].strip().lower()
                    if content_type not in VIDEO_CONTENT_TYPES:
                        return None
                    data = bytearray()
                    for chunk in response.iter_bytes():
                        data.extend(chunk)
                        if len(data) > MAX_VIDEO_BYTES:
                            return None
                    return bytes(data), content_type
    except Exception as exc:  # noqa: BLE001 - reported as a failed save
        logger.warning("Social video fetch failed: %s", type(exc).__name__)
    return None


def download_social_video(
    platform: str,
    link: str,
    *,
    video_id: str,
    caller: Callable[[dict, dict], list[dict]] | None = None,
    fetch: Callable[[str, str], tuple[bytes, str] | None] | None = None,
    store_bytes: Callable[[bytes, str, str], str | None] | None = None,
) -> dict:
    run_meta: dict[str, Any] = {}
    fetcher = fetch or _fetch
    if caller is not None:
        attempts = [(None, caller)]
    else:
        from competitors.apify_client import _call_actor_with_failover

        def live(actor: str):
            return lambda payload, meta: _call_actor_with_failover(WORKLOAD, actor, payload, meta)

        actors = {
            "instagram": [INSTAGRAM_ACTOR_ID, INSTAGRAM_REEL_ACTOR_ID],
            "facebook": [FACEBOOK_REELS_ACTOR_ID],
        }[platform]
        attempts = [(actor, live(actor)) for actor in actors]

    reason = "no_item"
    fetched = None
    for actor, call in attempts:
        try:
            items = call(build_input(platform, link, actor=actor), run_meta)
        except Exception as exc:  # noqa: BLE001 - a shortlist must never raise
            logger.warning("Social video lookup failed: %s", type(exc).__name__)
            reason = "actor_failed"
            continue
        if not items:
            reason = "no_item"
            continue
        reason = "no_media"
        for url in media_urls(platform, items):
            fetched = fetcher(platform, url)
            if fetched:
                break
        if fetched:
            break
    if not fetched:
        return {"ok": False, "reason": reason, "cost_usd": run_meta.get("cost_usd")}
    data, content_type = fetched
    key = (store_bytes or _default_store)(data, video_key(video_id), content_type)
    if not key:
        return {"ok": False, "reason": "store_failed", "cost_usd": run_meta.get("cost_usd")}
    return {"ok": True, "key": key, "bytes": len(data), "cost_usd": run_meta.get("cost_usd")}


__all__ = ["build_input", "download_social_video", "host_allowed", "media_urls"]
