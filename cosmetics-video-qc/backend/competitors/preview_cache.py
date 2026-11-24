"""competitors/preview_cache.py — keep the poster of a captured ad (P4.2 STEP 2c).

Meta's CDN links carry an expiry (the ``oe=`` parameter), so a preview captured today
breaks tomorrow and the card has nothing to show. At capture time we therefore download
ONLY the poster/cover image (never a video), cap it at 400 KB, and store it in the bucket
the backend already uses for uploads and report PDFs (``storage/s3.py`` — no new vendor).

The durable value is ``metrics.preview_cache_key``; ``metrics.preview_cache_url`` is a
presigned URL written at capture time for convenience, and the ads API re-presigns from
the key on every read. P-IMG gives the two preview prefixes no lifecycle expiry at all,
so a very old capture keeps its poster; if a legacy row's object is already gone, the
card falls back to the live URL and then to its designed placeholder. Nothing here ever
raises into the capture.

    python -m db.backfill_preview_cache --limit 50      # backfill the latest captures
"""

from __future__ import annotations

import hashlib
import io
import logging
from typing import Any, Callable

logger = logging.getLogger("competitors.preview_cache")

MAX_PREVIEW_BYTES = 400_000
PREVIEW_TIMEOUT_SEC = 10.0
PREVIEW_PREFIX = "competitor-ads/previews"
ALLOWED_CONTENT_TYPES = ("image/jpeg", "image/png", "image/webp", "image/jpg")
# P-IMG: over-cap images are downscaled instead of dropped; a browser-like agent avoids
# the signed CDN URLs that reject the default httpx user agent.
MAX_PREVIEW_LONG_SIDE = 720
JPEG_QUALITY = 80
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)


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


def _raw_item(raw: dict) -> dict:
    """Use the original provider item when a stored row wraps it as ``raw_json.raw_json``.

    Older Meta captures stored the normalized row itself in ``raw_json`` and kept the
    Apify item one level down; the snapshot media in that inner object was invisible to
    ``preview_image_url`` and 163 ads showed the placeholder despite having an image.
    """
    inner = raw.get("raw_json")
    return inner if isinstance(inner, dict) else raw


def _poster_from_video(video: dict) -> str | None:
    for key in (
        "videoPreviewImageUrl", "previewImageUrl", "thumbnailUrl",
        "videoPreviewImageURL", "thumbnail_url", "cover_url", "coverUrl",
    ):
        if is_http(video.get(key)) and not is_video_url(video.get(key)):
            return _text(video[key])
    return None


def _poster_from_images(images) -> str | None:
    for image in images or []:
        if isinstance(image, dict):
            for key in ("originalImageUrl", "resizedImageUrl", "imageUrl", "image_url", "url"):
                if is_http(image.get(key)) and not is_video_url(image.get(key)):
                    return _text(image[key])
        elif is_http(image) and not is_video_url(image):
            return _text(image)
    return None


def preview_image_url(ad: dict) -> str | None:
    """The poster the provider gave us: the video cover first, then the first real image.

    P-IMG: also reads the nested provider item, Spark's ``thumbnail_url``, and Google's
    camelCase ``imageUrl`` / ``mediaUrls`` values.
    """
    raw = _raw_item(ad.get("raw_json") if isinstance(ad.get("raw_json"), dict) else {})
    snapshot = raw.get("snapshot") if isinstance(raw.get("snapshot"), dict) else {}

    for video in (snapshot.get("videos") or []) + (snapshot.get("extraVideos") or []):
        if isinstance(video, dict):
            poster = _poster_from_video(video)
            if poster:
                return poster
    for card in (snapshot.get("cards") or []) + (raw.get("cards") or []):
        if isinstance(card, dict):
            for key in ("resizableImageUrl", "resizedImageUrl", "originalImageUrl", "image_url", "imageUrl"):
                if is_http(card.get(key)) and not is_video_url(card.get(key)):
                    return _text(card[key])
    poster = _poster_from_images(snapshot.get("images")) or _poster_from_images(snapshot.get("extraImages"))
    if poster:
        return poster
    for key in (
        "resizedImageUrl", "resized_image_url", "originalImageUrl", "original_image_url",
        "image_url", "imageUrl", "thumbnail_url", "thumbnailUrl", "cover_url", "coverUrl",
    ):
        if is_http(raw.get(key)) and not is_video_url(raw.get(key)):
            return _text(raw[key])
    video_detail = raw.get("video_detail") if isinstance(raw.get("video_detail"), dict) else {}
    poster = _poster_from_images(video_detail.get("images"))
    if poster:
        return poster
    for url in raw.get("mediaUrls") or []:
        if is_http(url) and not is_video_url(url):
            return _text(url)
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


def _downscale_image(data: bytes, content_type: str) -> tuple[bytes, str] | None:
    """Re-encode an over-cap image as a small JPEG (long side <= 720, quality ~80).

    Returns ``(bytes, "image/jpeg")`` or None when Pillow cannot decode it or the result
    is still above ``MAX_PREVIEW_BYTES``. Never raises.
    """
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
            converted.thumbnail(
                (MAX_PREVIEW_LONG_SIDE, MAX_PREVIEW_LONG_SIDE),
                Image.Resampling.LANCZOS,
            )
            for quality in (JPEG_QUALITY, 70, 60):
                buffer = io.BytesIO()
                converted.save(buffer, format="JPEG", quality=quality, optimize=True)
                payload = buffer.getvalue()
                if len(payload) <= MAX_PREVIEW_BYTES:
                    logger.info(
                        "Poster downscaled: input=%s bytes (%s) output=%s bytes (image/jpeg, longest side %s)",
                        len(data), content_type or "unknown", len(payload),
                        max(converted.size),
                    )
                    return payload, "image/jpeg"
        logger.warning(
            "Poster too large and could not be reduced under %s bytes (content_type=%s)",
            MAX_PREVIEW_BYTES, content_type or "unknown",
        )
        return None
    except Exception as exc:  # noqa: BLE001 - a capture must never fail here
        logger.warning("Poster downscale failed: %s (content_type=%s)", type(exc).__name__, content_type or "unknown")
        return None


def download_image(
    url: str,
    *,
    attempts: int = DOWNLOAD_ATTEMPTS,
    backoff: float = DOWNLOAD_BACKOFF_SEC,
    sleep: Callable[[float], None] | None = None,
) -> tuple[bytes, str] | None:
    """P9 STEP 3a: GET the image up to `attempts` times with a short backoff.

    A connection error (ConnectError, a reset, a timeout) is retried; a 4xx is not,
    because the link is gone rather than flaky. An image over ``MAX_PREVIEW_BYTES`` is
    downscaled with Pillow instead of being dropped. Diagnostics log only the HTTP status
    class and content-type, never the URL or its query/token. Never raises.
    """
    import time

    import httpx

    wait = sleep or time.sleep
    for attempt in range(max(1, attempts)):
        try:
            with httpx.Client(
                timeout=PREVIEW_TIMEOUT_SEC,
                follow_redirects=True,
                headers={"User-Agent": USER_AGENT, "Accept": "image/*,*/*;q=0.8"},
            ) as client:
                response = client.get(url)
            status = int(response.status_code)
            content_type = (response.headers.get("content-type") or "").split(";")[0].strip().lower()
            if status >= 500 and attempt + 1 < attempts:
                wait(backoff * (attempt + 1))
                continue
            if status >= 400:
                logger.warning(
                    "Poster download rejected: status=%s (%sxx) content_type=%s",
                    status, status // 100, content_type or "unknown",
                )
                return None
            if content_type not in ALLOWED_CONTENT_TYPES:
                logger.warning(
                    "Poster download skipped: status=%s content_type=%s (not an allowed image type)",
                    status, content_type or "unknown",
                )
                return None
            data = response.content
            if not data:
                logger.warning("Poster download empty: status=%s content_type=%s", status, content_type)
                return None
            if len(data) > MAX_PREVIEW_BYTES:
                converted = _downscale_image(data, content_type)
                if not converted:
                    return None
                return converted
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


def _prepare_bytes(data: bytes, content_type: str) -> tuple[bytes, str] | None:
    """Keep a small image as-is; downscale an over-cap one. Never raises."""
    if not data:
        return None
    if len(data) <= MAX_PREVIEW_BYTES:
        return data, content_type
    return _downscale_image(data, content_type)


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
        # inside a capture), so skip without a URL in the log.
        from storage import s3

        if not s3.is_configured():
            logger.info("Preview cache skipped for ad %s: object storage is not configured", ad.get("ad_archive_id"))
            return {}
    try:
        fetched = fetch(url)
        if not fetched:
            logger.info("Preview not cached for ad %s (expired link or unusable image)", ad.get("ad_archive_id"))
            return {}
        prepared = _prepare_bytes(*fetched)
        if not prepared:
            logger.info("Preview not cached for ad %s (image could not be reduced under the cap)", ad.get("ad_archive_id"))
            return {}
        data, content_type = prepared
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
            logger.info(
                "Post thumbnail cache skipped for %s post %s: object storage is not configured",
                post.get("platform"), post.get("id"),
            )
            return {}
    try:
        fetched = fetch(url)
        if not fetched:
            return {"thumbnail_cache_status": "failed", "thumbnail_retry_at": _now()}
        prepared = _prepare_bytes(*fetched)
        if not prepared:
            return {"thumbnail_cache_status": "failed", "thumbnail_retry_at": _now()}
        data, content_type = prepared
        stored = put(data, post_preview_key(post, url), content_type)
        if not stored:
            return {"thumbnail_cache_status": "failed", "thumbnail_retry_at": _now()}
        return {**stored, "preview_source_url": url, "thumbnail_cache_status": "cached"}
    except Exception as exc:  # noqa: BLE001 - a capture must keep going
        logger.warning(
            "Post thumbnail cache skipped for %s post %s: %s",
            post.get("platform"), post.get("id"), type(exc).__name__,
        )
        return {"thumbnail_cache_status": "failed", "thumbnail_retry_at": _now()}


def _now() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat()


def cached_object_exists(key: Any) -> bool | None:
    """Does the cached object still exist? None when storage is not configured.

    Rows cached before P-IMG can point at objects the old 14-day whole-bucket rule
    already deleted. The caller then falls back to the live URL and finally to the
    designed placeholder (never an empty box), or re-caches the poster.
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
    """Read-only: is either preview prefix still covered by a bucket expiry rule?

    Never changes a bucket setting. Reports, per rule, whether the preview keys fall under
    it; ``exposed=True`` means cached posters are deleted when the rule expires them.
    Under the P-IMG rule set both preview prefixes have no matching rule and the result is
    ``exposed=False``.
    """
    from storage import s3

    if not s3.is_configured():
        return {"configured": False, "exposed": None, "rules": [], "message": "S3 is not configured"}
    client = s3.get_client()
    bucket = s3.bucket_name()
    try:
        config = client.get_bucket_lifecycle_configuration(Bucket=bucket)
    except Exception as exc:  # noqa: BLE001 - report, never raise
        code = ""
        if hasattr(exc, "response"):
            code = str((exc.response.get("Error", {}) or {}).get("Code", ""))
        if code in ("NoSuchLifecycleConfiguration", "NoSuchLifecycleConfigurationError"):
            return {
                "configured": True,
                "exposed": False,
                "rules": [],
                "bucket": bucket,
                "message": "No lifecycle configuration: cached posters are kept",
            }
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
            "A preview prefix is still covered by an expiry rule and cached posters are deleted"
            if exposed
            else "No lifecycle rule covers either preview prefix: cached posters are kept"
        ),
    }

def exempt_preview_lifecycle(dry_run: bool = True) -> dict:
    """P-IMG: the rule set that keeps cached previews forever.

    The bucket used to have one rule with an empty prefix, which also deleted every
    cached poster after 14 days. The new rule set has one scoped 14-day rule per
    regenerable prefix (uploads/, videos/, frames/, healthcheck/) and NO rule at all
    for ``competitor-posts/previews`` or ``competitor-ads/previews``.

    RUN 15 / F2-08: the report prefix is NOT in that list. F-04 removed it because a
    finished report PDF is the audit trail and cannot be regenerated; the source of
    truth is ``storage.s3.EXPIRING_PREFIXES``.

    Applying REPLACES the bucket's lifecycle configuration (S3 has no append/merge), so
    ``dry_run=True`` (the default) prints the plan and changes nothing. The equivalent
    apply command is ``python -m storage.s3 --configure``.
    """
    from storage import s3

    if not s3.is_configured():
        return {"configured": False, "changed": False, "message": "S3 is not configured"}
    client = s3.get_client()
    bucket = s3.bucket_name()
    current = client.get_bucket_lifecycle_configuration(Bucket=bucket)
    planned = s3.lifecycle_configuration()["Rules"]
    plan = {"configured": True, "bucket": bucket, "dry_run": dry_run,
            "before": current.get("Rules") or [], "after": planned}
    if dry_run:
        plan.update({
            "changed": False,
            "message": (
                "dry run: nothing was changed; applying replaces the current rules and "
                "leaves both preview prefixes without an expiry"
            ),
        })
        return plan
    client.put_bucket_lifecycle_configuration(Bucket=bucket, LifecycleConfiguration={"Rules": planned})
    plan.update({
        "changed": True,
        "message": "scoped expiry applied; the two preview prefixes are no longer covered",
    })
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
