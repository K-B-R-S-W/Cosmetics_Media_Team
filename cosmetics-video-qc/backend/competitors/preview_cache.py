"""competitors/preview_cache.py — keep the poster of a captured ad (P4.2 STEP 2c).

Meta's CDN links carry an expiry (the ``oe=`` parameter), so a preview captured today
breaks tomorrow and the card has nothing to show. At capture time we therefore download
ONLY the poster/cover image (never a video), cap it at 400 KB, and store it in the bucket
the backend already uses for uploads and report PDFs (``storage/s3.py`` — no new vendor).

The durable value is ``metrics.preview_cache_key``; ``metrics.preview_cache_url`` is a
presigned URL written at capture time for convenience, and the ads API re-presigns from
the key on every read. The bucket's 14-day lifecycle applies to these objects, so a very
old capture falls back to the live Meta URL and then to the card's "Preview expired"
placeholder - nothing here ever raises into the capture.

    python -m db.backfill_preview_cache --limit 50      # backfill the latest captures
"""

from __future__ import annotations

import hashlib
import logging
from typing import Any, Callable

logger = logging.getLogger("competitors.preview_cache")

MAX_PREVIEW_BYTES = 400_000
PREVIEW_TIMEOUT_SEC = 10.0
PREVIEW_PREFIX = "competitor-ads/previews"
ALLOWED_CONTENT_TYPES = ("image/jpeg", "image/png", "image/webp", "image/jpg")


def _text(value: Any) -> str:
    if value is None:
        return ""
    return str(value).strip()


def is_http(value: Any) -> bool:
    return _text(value).startswith("http")


def is_video_url(url: Any) -> bool:
    """A video file is never a poster (same rules as the frontend's isVideoUrl)."""
    value = _text(url).lower()
    if not value:
        return False
    if any(ext in value for ext in (".mp4", ".m4v", ".mov", ".webm")):
        return True
    if "/video/" in value:
        return True
    return "video/mp4" in value or "video/webm" in value


def preview_image_url(ad: dict) -> str | None:
    """The poster Meta gave us: the video's own cover first, then the first real image."""
    raw = ad.get("raw_json") if isinstance(ad.get("raw_json"), dict) else {}
    snapshot = raw.get("snapshot") if isinstance(raw.get("snapshot"), dict) else {}

    for video in snapshot.get("videos") or []:
        if isinstance(video, dict):
            for key in ("videoPreviewImageUrl", "previewImageUrl", "thumbnailUrl", "videoPreviewImageURL"):
                if is_http(video.get(key)):
                    return _text(video[key])
    for card in (snapshot.get("cards") or []) + (raw.get("cards") or []):
        if isinstance(card, dict):
            for key in ("resizableImageUrl", "resizedImageUrl", "originalImageUrl", "image_url", "imageUrl"):
                if is_http(card.get(key)) and not is_video_url(card.get(key)):
                    return _text(card[key])
    for image in snapshot.get("images") or []:
        url = image.get("originalImageUrl") if isinstance(image, dict) else image
        if is_http(url) and not is_video_url(url):
            return _text(url)
    for key in ("resizedImageUrl", "resized_image_url", "originalImageUrl", "original_image_url", "image_url"):
        if is_http(raw.get(key)) and not is_video_url(raw.get(key)):
            return _text(raw[key])
    for url in ad.get("creative_urls") or []:
        if is_http(url) and not is_video_url(url):
            return _text(url)
    return None


def preview_key(ad: dict, url: str) -> str:
    """A stable object key: ad identity + a hash of the URL (same ad, same key)."""
    identity = _text(ad.get("ad_archive_id")) or hashlib.sha1(_text(url).encode("utf-8")).hexdigest()[:16]
    digest = hashlib.sha1(_text(url).encode("utf-8")).hexdigest()[:10]
    lowered = _text(url).lower()
    extension = ".png" if ".png" in lowered else (".webp" if ".webp" in lowered else ".jpg")
    return f"{PREVIEW_PREFIX}/{identity}-{digest}{extension}"


def _default_download(url: str) -> tuple[bytes, str] | None:
    """GET the poster. Returns (bytes, content_type) or None; never raises."""
    return download_image(url)


DOWNLOAD_ATTEMPTS = 3
DOWNLOAD_BACKOFF_SEC = 0.5


def download_image(
    url: str,
    *,
    attempts: int = DOWNLOAD_ATTEMPTS,
    backoff: float = DOWNLOAD_BACKOFF_SEC,
    sleep: Callable[[float], None] | None = None,
) -> tuple[bytes, str] | None:
    """P9 STEP 3a: GET the image up to `attempts` times with a short backoff.

    A connection error (ConnectError, a reset, a timeout) is retried; a 4xx is not,
    because the link is gone rather than flaky. Never raises.
    """
    import time

    import httpx

    wait = sleep or time.sleep
    for attempt in range(max(1, attempts)):
        try:
            with httpx.Client(timeout=PREVIEW_TIMEOUT_SEC, follow_redirects=True) as client:
                response = client.get(url)
            if response.status_code >= 500 and attempt + 1 < attempts:
                wait(backoff * (attempt + 1))
                continue
            if response.status_code >= 400:
                return None
            content_type = (response.headers.get("content-type") or "").split(";")[0].strip().lower()
            if content_type not in ALLOWED_CONTENT_TYPES:
                return None
            data = response.content
            if not data or len(data) > MAX_PREVIEW_BYTES:
                return None
            return data, content_type
        except (httpx.ConnectError, httpx.ReadTimeout, httpx.RemoteProtocolError, httpx.ConnectTimeout) as exc:
            if attempt + 1 >= attempts:
                logger.warning("Poster download failed after %s attempts: %s", attempts, type(exc).__name__)
                return None
            wait(backoff * (attempt + 1))
        except Exception as exc:  # noqa: BLE001 - never raise into a capture
            logger.warning("Poster download error: %s", type(exc).__name__)
            return None
    return None


def _default_store(data: bytes, key: str, content_type: str) -> dict | None:
    """Put the bytes in the existing bucket. Returns the metrics additions or None."""
    from storage import s3

    if not s3.is_configured():
        return None
    stored_key = s3.upload_bytes(data, key, content_type)
    url = None
    try:
        url = s3.presign_get(stored_key)
    except Exception:  # a presign failure must not lose the stored object
        url = None
    return {"preview_cache_key": stored_key, "preview_cache_url": url}


def cache_preview_image(
    ad: dict,
    *,
    download: Callable[[str], tuple[bytes, str] | None] | None = None,
    store: Callable[[bytes, str, str], dict | None] | None = None,
) -> dict:
    """Download and store one poster. Returns {} when anything is unavailable.

    Never raises: a capture must not fail because a CDN link is expired, a bucket is not
    configured, or the image is too large.
    """
    url = preview_image_url(ad)
    if not url:
        return {}
    fetch = download or _default_download
    put = store or _default_store
    if store is None:
        # No bucket configured: downloading would be pointless (and a live network call
        # inside a capture), so skip silently.
        from storage import s3

        if not s3.is_configured():
            return {}
    try:
        fetched = fetch(url)
        if not fetched:
            logger.info("Preview not cached (unavailable or too large): %s", url[:120])
            return {}
        data, content_type = fetched
        if not data or len(data) > MAX_PREVIEW_BYTES:
            return {}
        stored = put(data, preview_key(ad, url), content_type)
        if not stored:
            return {}
        return {**stored, "preview_source_url": url}
    except Exception as exc:  # noqa: BLE001 - the capture must keep going
        logger.warning("Preview cache skipped for %s: %s", ad.get("ad_archive_id"), type(exc).__name__)
        return {}


# ------------------------------------------------------------------ P7 post media ---

POST_PREVIEW_PREFIX = "competitor-posts/previews"


def post_preview_key(post: dict, url: str) -> str:
    """A stable key for one post thumbnail: platform+post URL identity + URL hash."""
    identity = hashlib.sha1(
        f"{_text(post.get('platform'))}:{_text(post.get('post_url'))}".encode("utf-8")
    ).hexdigest()[:16]
    digest = hashlib.sha1(_text(url).encode("utf-8")).hexdigest()[:10]
    lowered = _text(url).lower()
    extension = ".png" if ".png" in lowered else (".webp" if ".webp" in lowered else ".jpg")
    return f"{POST_PREVIEW_PREFIX}/{identity}-{digest}{extension}"


def cache_post_thumbnail(
    post: dict,
    *,
    download: Callable[[str], tuple[bytes, str] | None] | None = None,
    store: Callable[[bytes, str, str], dict | None] | None = None,
) -> dict:
    """Download and store one post thumbnail (never a video). Returns {} on any failure.

    P9 STEP 3a: the download retries twice with a short backoff. When it still fails the
    caller keeps the live ``thumbnail_url`` and records ``thumbnail_cache_status="failed"``
    (``thumbnail_retry_at``) so the next scan or backfill retries ONLY the failures instead
    of re-downloading every thumbnail.
    """
    url = _text(post.get("thumbnail_url"))
    if not is_http(url) or is_video_url(url):
        return {}
    fetch = download or _default_download
    put = store or _default_store
    if store is None:
        from storage import s3

        if not s3.is_configured():
            return {}
    try:
        fetched = fetch(url)
        if not fetched:
            return {"thumbnail_cache_status": "failed", "thumbnail_retry_at": _now()}
        data, content_type = fetched
        if not data or len(data) > MAX_PREVIEW_BYTES:
            return {"thumbnail_cache_status": "failed", "thumbnail_retry_at": _now()}
        stored = put(data, post_preview_key(post, url), content_type)
        if not stored:
            return {"thumbnail_cache_status": "failed", "thumbnail_retry_at": _now()}
        return {**stored, "preview_source_url": url, "thumbnail_cache_status": "cached"}
    except Exception as exc:  # noqa: BLE001 - a capture must keep going
        logger.warning("Post thumbnail cache skipped for %s: %s", post.get("post_url"), type(exc).__name__)
        return {"thumbnail_cache_status": "failed", "thumbnail_retry_at": _now()}


def _now() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat()


def cached_object_exists(key: Any) -> bool | None:
    """Does the cached object still exist? None when storage is not configured.

    A cached preview expires after the bucket's 14-day lifecycle, so a row that still
    holds a cache key can point at a deleted object. The caller then falls back to the
    live URL and finally to the designed placeholder (never an empty box).
    """
    from storage import s3

    key_text = _text(key)
    if not key_text or not s3.is_configured():
        return None
    try:
        return s3.exists(key_text)
    except Exception:  # noqa: BLE001 - an unknown state must not break a page
        return None


# ------------------------------------------------------- P9 STEP 3d lifecycle ---

PREVIEW_PREFIXES = (PREVIEW_PREFIX, POST_PREVIEW_PREFIX)


def lifecycle_status() -> dict:
    """Read-only: is the preview prefix still covered by the bucket expiry?

    Never changes a bucket setting. Reports, per rule, whether the preview keys fall under
    it; ``exposed=True`` means cached posters are deleted when the rule expires them.
    """
    from storage import s3

    if not s3.is_configured():
        return {"configured": False, "exposed": None, "rules": [], "message": "S3 is not configured"}
    client = s3.get_client()
    bucket = s3.bucket_name()
    try:
        config = client.get_bucket_lifecycle_configuration(Bucket=bucket)
    except Exception as exc:  # noqa: BLE001 - report, never raise
        return {
            "configured": True,
            "exposed": None,
            "rules": [],
            "bucket": bucket,
            "message": f"{type(exc).__name__}: {str(exc)[:200]}",
        }
    rules = []
    exposed = False
    for rule in config.get("Rules") or []:
        if str(rule.get("Status", "")).lower() != "enabled":
            continue
        expiration = rule.get("Expiration") or {}
        days = expiration.get("Days")
        if not days and not expiration.get("Date"):
            continue
        prefix = ((rule.get("Filter") or {}).get("Prefix")
                  or (rule.get("Prefix") if isinstance(rule.get("Prefix"), str) else "")
                  or "")
        covered = [p for p in PREVIEW_PREFIXES if p.startswith(prefix)]
        if covered:
            exposed = True
        rules.append({
            "id": rule.get("ID"),
            "prefix": prefix,
            "days": days,
            "covers_previews": covered,
        })
    return {
        "configured": True,
        "bucket": bucket,
        "exposed": exposed,
        "rules": rules,
        "message": (
            "The preview prefix is still covered by an expiry rule and cached posters are deleted"
            if exposed
            else "No lifecycle rule covers the preview prefix: cached posters are kept"
        ),
    }

def exempt_preview_lifecycle(dry_run: bool = True) -> dict:
    """P9 STEP 3d: the minimal change that exempts the preview prefixes from the expiry.

    The bucket has one rule with an empty prefix (``expire-objects-14-days``). This keeps
    that rule for real uploads and replaces it with two scoped rules: the same 14-day
    expiry for the UPLOAD prefixes, and a 365-day expiry for the two preview prefixes
    (a cache entry older than a year is worthless, but a reel poster must not vanish in
    two weeks). ``dry_run=True`` returns the plan and changes nothing.
    """
    from storage import s3

    if not s3.is_configured():
        return {"configured": False, "changed": False, "message": "S3 is not configured"}
    client = s3.get_client()
    bucket = s3.bucket_name()
    current = client.get_bucket_lifecycle_configuration(Bucket=bucket)
    keep = []
    for rule in current.get("Rules") or []:
        prefix = ((rule.get("Filter") or {}).get("Prefix")
                  or (rule.get("Prefix") if isinstance(rule.get("Prefix"), str) else "")
                  or "")
        if any(p.startswith(prefix) or prefix.startswith(p) for p in PREVIEW_PREFIXES):
            continue
        keep.append(rule)
    planned = keep + [
        {"ID": "expire-uploads", "Status": "Enabled", "Filter": {"Prefix": ""},
         "Expiration": {"Days": 14}},
        {"ID": "expire-post-previews-1y", "Status": "Enabled",
         "Filter": {"Prefix": POST_PREVIEW_PREFIX + "/"}, "Expiration": {"Days": 365}},
        {"ID": "expire-ad-previews-1y", "Status": "Enabled",
         "Filter": {"Prefix": PREVIEW_PREFIX + "/"}, "Expiration": {"Days": 365}},
    ]
    plan = {"configured": True, "bucket": bucket, "dry_run": dry_run,
            "before": current.get("Rules") or [], "after": planned}
    if dry_run:
        plan.update({"changed": False, "message": "dry run: nothing was changed"})
        return plan
    client.put_bucket_lifecycle_configuration(Bucket=bucket, LifecycleConfiguration={"Rules": planned})
    plan.update({"changed": True, "message": "preview prefixes now expire after 365 days, not 14"})
    return plan


def main(argv: list[str] | None = None) -> int:
    import argparse
    import json as _json

    parser = argparse.ArgumentParser(
        prog="python -m competitors.preview_cache",
        description="Inspect (read-only) and exempt the cached preview prefix.",
    )
    parser.add_argument("--check-lifecycle", action="store_true",
                        help="report whether the preview prefix is still covered by an expiry rule")
    parser.add_argument("--exempt-lifecycle", action="store_true",
                        help="print the minimal lifecycle change that exempts the preview prefixes")
    parser.add_argument("--apply", action="store_true",
                        help="with --exempt-lifecycle: apply the change (default is a dry run)")
    args = parser.parse_args(argv)
    if args.check_lifecycle:
        status = lifecycle_status()
        print(_json.dumps(status, indent=2, default=str))
        return 0 if status.get("exposed") is False or status.get("configured") is False else 1
    if args.exempt_lifecycle:
        print(_json.dumps(exempt_preview_lifecycle(dry_run=not args.apply), indent=2, default=str))
        return 0
    parser.print_help()
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
