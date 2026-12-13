"""
scrapers/single_post.py — Targeted Single-Post Checkpoint Metric Refetcher
Master Spec v1 (§17) + Phase 12
"""
from __future__ import annotations

import logging
import re
from urllib.parse import parse_qs, urlparse

logger = logging.getLogger("scrapers.single_post")


def _extract_instagram_shortcode(url: str) -> str | None:
    match = re.search(r"instagram\.com/(?:p|reel|tv)/([^/?#&]+)", url)
    return match.group(1) if match else None


def _extract_youtube_video_id(url: str) -> str | None:
    parsed = urlparse(url)
    if "youtu.be" in parsed.netloc:
        return parsed.path.strip("/")
    if "youtube.com" in parsed.netloc:
        for marker in ("/shorts/", "/live/", "/embed/"):
            if marker in parsed.path:
                return parsed.path.split(marker)[-1].split("/")[0].split("?")[0]
        qs = parse_qs(parsed.query)
        if "v" in qs and qs["v"]:
            return qs["v"][0]
    return None


def refetch_single_post_metrics(platform: str, post_url: str) -> dict[str, int]:
    """
    Fetches exact snapshot engagement and view metrics for a specific post URL.
    Returns normalized dict: {actual_views, actual_likes, actual_comments, actual_shares, actual_saves}

    Raises RuntimeError when the metrics could not be read. It used to return all zeros on any
    failure, which the legacy checkpoint logger then stored as a real "0 views" result.
    """
    from prediction.retrieval import normalize_platform
    norm_plat = normalize_platform(platform)
    clean_url = str(post_url or "").strip()
    if not clean_url:
        raise ValueError("post_url cannot be empty.")

    metrics = {
        "actual_views": 0,
        "actual_likes": 0,
        "actual_comments": 0,
        "actual_shares": 0,
        "actual_saves": 0,
    }
    got_metrics = False

    if norm_plat in ("facebook", "youtube"):
        # One implementation for both: the checkpoint fetcher (Apify Facebook actor / YouTube API).
        result = fetch_checkpoint_post_metrics(norm_plat, clean_url)
        if not result.get("ok") or not isinstance(result.get("metrics"), dict):
            raise RuntimeError(f"{norm_plat} metrics unavailable: {result.get('error_code') or 'unknown'}")
        got = result["metrics"]
        return {key: int(got.get(key) or 0) for key in metrics}

    try:
        if norm_plat == "tiktok":
            from competitors.apify_client import _call_actor_with_failover, _normalize_tiktok, APIFY_ACTORS
            actor_id = APIFY_ACTORS.get("tiktok", "clockworks/tiktok-scraper")
            run_input = {
                "postURLs": [clean_url],
                "resultsPerPage": 1,
                "shouldDownloadVideos": False,
                "shouldDownloadCovers": False,
                "shouldDownloadSubtitles": False,
                "shouldDownloadSlideshowImages": False,
                "commentsPerPost": 0,
            }
            logger.info("Running TikTok single post refetch for %s", clean_url)
            items = _call_actor_with_failover("tiktok", actor_id, run_input)
            if items:
                norm_item = _normalize_tiktok(items[0], "own_post")
                metrics["actual_views"] = int(norm_item.get("views") or 0)
                metrics["actual_likes"] = int(norm_item.get("likes") or 0)
                metrics["actual_comments"] = int(norm_item.get("comments") or 0)
                metrics["actual_shares"] = int(norm_item.get("shares") or 0)
                metrics["actual_saves"] = int(norm_item.get("saves") or 0)
                got_metrics = True

        elif norm_plat == "instagram":
            apify_success = False
            try:
                from competitors.apify_client import _call_actor_with_failover, _normalize_instagram, APIFY_ACTORS
                actor_id = APIFY_ACTORS.get("instagram", "nH2AHrwxeTRJoN5hX")
                run_input = {
                    "directUrls": [clean_url],
                    "resultsType": "posts",
                    "resultsLimit": 1,
                    "addParentData": False,
                    "dataDetailLevel": "detailedData",
                }
                logger.info("Running Instagram Apify single post refetch for %s", clean_url)
                items = _call_actor_with_failover("instagram", actor_id, run_input)
                if items:
                    norm_item = _normalize_instagram(items[0], "own_post")
                    views = int(norm_item.get("views") or 0)
                    likes = int(norm_item.get("likes") or 0)
                    comments = int(norm_item.get("comments") or 0)
                    if views > 0 or likes > 0 or comments > 0:
                        metrics["actual_views"] = views
                        metrics["actual_likes"] = likes
                        metrics["actual_comments"] = comments
                        apify_success = True
                        got_metrics = True
            except Exception as apify_err:
                logger.warning("Apify Instagram single post failed, will fall back to instaloader: %s", apify_err)

            if not apify_success:
                shortcode = _extract_instagram_shortcode(clean_url)
                if shortcode:
                    logger.info("Falling back to Instaloader for shortcode %s", shortcode)
                    from scrapers.instagram.downloader import fetch_single_post_by_shortcode
                    instaloader_item = fetch_single_post_by_shortcode(shortcode)
                    if instaloader_item:
                        metrics["actual_views"] = int(instaloader_item.get("views") or 0)
                        metrics["actual_likes"] = int(instaloader_item.get("likes") or 0)
                        metrics["actual_comments"] = int(instaloader_item.get("comments") or 0)
                        got_metrics = True

    except Exception as e:
        logger.error("Failed to refetch single post metrics for %s on %s: %s", clean_url, platform, _sanitize_error_message(e))
        raise RuntimeError(f"{norm_plat} metrics unavailable: {type(e).__name__}") from e

    if not got_metrics:
        raise RuntimeError(f"{norm_plat} metrics unavailable: no data returned")
    return metrics


_PLATFORM_ALLOWED_HOSTS: dict[str, tuple[str, ...]] = {
    "tiktok": ("tiktok.com",),
    "instagram": ("instagram.com", "instagr.am"),
    # Mirrors frontend/src/lib/checkpointPolicy.js PLATFORM_ALLOWED_HOSTS (parity-tested).
    "facebook": ("facebook.com", "fb.watch", "fb.com"),
    "youtube": ("youtube.com", "youtu.be"),
}

_YOUTUBE_VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")


def _extract_tiktok_video_id(url: str) -> str | None:
    match = re.search(r"tiktok\.com/(?:@[^/]+/)?(?:video|photo)/(\d+)", url)
    return match.group(1) if match else None


def _host_matches_platform(url: str, platform: str) -> bool:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        return False
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return False
    allowed = _PLATFORM_ALLOWED_HOSTS.get(platform, ())
    return any(host == domain or host.endswith(f".{domain}") for domain in allowed)


_TIKTOK_POST_PATH = re.compile(r"^/(?:@[^/]+/)?(?:video|photo)/\d+|^/t/[A-Za-z0-9]+|^/embed/v2/\d+")
_INSTAGRAM_POST_PATH = re.compile(r"/(?:p|reel|reels|tv)/[A-Za-z0-9_-]+")
_FACEBOOK_POST_PATH = re.compile(r"/(?:reel|reels|videos?)/\d+|^/share/[rvp]/[A-Za-z0-9_-]+")


def post_url_problem(platform: str, url: str) -> str | None:
    """Why `url` is not a link to one post on `platform`, or None when it is.

    The host check alone accepted channel, profile and home pages; those can never return a
    post's views, so they must be refused at link time and again before any paid call.
    Mirrored by frontend/src/lib/checkpointPolicy.js `postUrlProblem` (parity-tested).
    """
    parsed = urlparse(str(url or "").strip())
    host = (parsed.hostname or "").lower()
    path = parsed.path or ""
    query = parse_qs(parsed.query)
    ok = False
    if platform == "tiktok":
        if host in ("vm.tiktok.com", "vt.tiktok.com"):
            ok = len(path.strip("/")) > 0
        else:
            ok = bool(_TIKTOK_POST_PATH.search(path))
    elif platform == "instagram":
        ok = bool(_INSTAGRAM_POST_PATH.search(path))
    elif platform == "facebook":
        if host == "fb.watch":
            ok = len(path.strip("/")) > 0
        elif path.rstrip("/") == "/watch":
            ok = bool(re.fullmatch(r"\d+", (query.get("v") or [""])[0]))
        else:
            ok = bool(_FACEBOOK_POST_PATH.search(path))
    elif platform == "youtube":
        video_id = _extract_youtube_video_id(str(url or "").strip())
        ok = bool(video_id and _YOUTUBE_VIDEO_ID.fullmatch(video_id))
    if ok:
        return None
    names = {"tiktok": "TikTok video", "instagram": "Instagram post or reel", "facebook": "Facebook reel or video", "youtube": "YouTube video or Short"}
    return f"Paste the link to one specific {names.get(platform, 'post')}, not a profile, page or channel."


def _is_provider_error_item(item: object) -> bool:
    if not isinstance(item, dict):
        return True
    for key in ("error", "errorCode", "errorDescription", "errorMessage"):
        val = item.get(key)
        if val not in (None, "", False):
            return True
    return False


def _item_matches_requested_post(platform: str, requested_url: str, raw_item: dict, norm_item: dict) -> bool:
    if platform == "instagram":
        req_code = _extract_instagram_shortcode(requested_url)
        if not req_code:
            return True
        item_code = (
            raw_item.get("shortCode")
            or raw_item.get("shortcode")
            or _extract_instagram_shortcode(str(raw_item.get("url") or norm_item.get("post_url") or ""))
        )
        if not item_code:
            return True
        return str(item_code).strip() == req_code

    if platform == "tiktok":
        req_id = _extract_tiktok_video_id(requested_url)
        if not req_id:
            return True
        raw_id = raw_item.get("id")
        if raw_id is not None and str(raw_id).strip():
            return str(raw_id).strip() == req_id
        url_id = _extract_tiktok_video_id(
            str(raw_item.get("webVideoUrl") or raw_item.get("shareUrl") or norm_item.get("post_url") or "")
        )
        if not url_id:
            return True
        return url_id == req_id

    return True


def _optional_int(value: object) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


_SECRET_PATTERNS = (
    re.compile(r"apify_api_[A-Za-z0-9_-]+", re.IGNORECASE),
    re.compile(r"([?&](?:token|api_?key|access_token)=)[^&\s]+", re.IGNORECASE),
    re.compile(r"(Bearer\s+)[A-Za-z0-9._-]+", re.IGNORECASE),
    # The Google API client puts the key in the request URL, and its errors echo that URL.
    re.compile(r"([?&]key=)[^&\s>\"']+", re.IGNORECASE),
    re.compile(r"AIza[0-9A-Za-z_-]{20,}"),
)


def _sanitize_error_message(raw: object, max_len: int = 240) -> str | None:
    if raw is None:
        return None
    text = " ".join(str(raw).split()).strip()
    if not text:
        return None
    for pat in _SECRET_PATTERNS:
        text = pat.sub(lambda m: f"{m.group(1)}[REDACTED]" if m.lastindex else "[REDACTED]", text)
    if len(text) > max_len:
        text = text[: max_len - 3].rstrip() + "..."
    return text


def _provider_error_detail(item: object) -> str | None:
    if not isinstance(item, dict):
        return None
    for key in ("errorDescription", "error", "errorMessage", "message"):
        val = item.get(key)
        if val:
            return _sanitize_error_message(val)
    return None


def fetch_checkpoint_post_metrics(
    platform: str | None,
    post_url: str | None,
    *,
    now_fn=None,
) -> dict:
    from datetime import datetime, timezone
    from prediction.checkpoint_policy import (
        canonical_checkpoint_platform,
        format_utc_iso,
        is_supported_platform,
    )

    clock = now_fn or (lambda: datetime.now(timezone.utc))
    request_started_at = format_utc_iso(clock())

    def _result(
        *,
        ok: bool,
        metrics: dict | None = None,
        error_code: str | None = None,
        error_message: str | None = None,
        retryable: bool = False,
        run_meta: dict | None = None,
        observed_at: str | None = None,
    ) -> dict:
        meta = run_meta or {}
        cost_val = meta.get("cost_usd")
        return {
            "ok": ok,
            "metrics": metrics,
            "error_code": error_code,
            "error_message": None if ok else _sanitize_error_message(error_message),
            "retryable": retryable,
            "apify_run_id": meta.get("run_id"),
            "cost_usd": float(cost_val) if cost_val is not None else None,
            "request_started_at": request_started_at,
            "observed_at": observed_at,
        }

    canonical_platform = canonical_checkpoint_platform(platform)
    if not canonical_platform or not is_supported_platform(canonical_platform):
        return _result(
            ok=False,
            error_code="unsupported_platform",
            error_message=f"Unsupported checkpoint platform: {platform}",
            retryable=False,
        )

    clean_url = str(post_url or "").strip()
    if not clean_url or not _host_matches_platform(clean_url, canonical_platform):
        return _result(
            ok=False,
            error_code="invalid_url",
            error_message=f"Invalid {canonical_platform} post URL",
            retryable=False,
        )

    problem = post_url_problem(canonical_platform, clean_url)
    if problem:
        return _result(ok=False, error_code="invalid_url", error_message=problem, retryable=False)

    run_meta: dict = {}

    if canonical_platform == "tiktok":
        from competitors.apify_client import APIFY_ACTORS, _call_actor_with_failover, _normalize_tiktok

        actor_id = APIFY_ACTORS.get("tiktok", "clockworks/tiktok-scraper")
        run_input = {
            "postURLs": [clean_url],
            "resultsPerPage": 1,
            "shouldDownloadVideos": False,
            "shouldDownloadCovers": False,
            "shouldDownloadSubtitles": False,
            "shouldDownloadSlideshowImages": False,
            "commentsPerPost": 0,
        }
        try:
            items = _call_actor_with_failover("tiktok", actor_id, run_input, run_meta=run_meta)
        except Exception as exc:
            logger.warning("TikTok checkpoint scrape failed for %s: %s", clean_url, exc)
            return _result(
                ok=False,
                error_code="scraper_error",
                error_message=f"{type(exc).__name__}: {exc}",
                retryable=True,
                run_meta=run_meta,
                observed_at=run_meta.get("finished_at") or format_utc_iso(clock()),
            )

        observed_at = run_meta.get("finished_at") or format_utc_iso(clock())
        if not items:
            return _result(
                ok=False,
                error_code="empty_dataset",
                error_message="TikTok actor returned an empty dataset",
                retryable=True,
                run_meta=run_meta,
                observed_at=observed_at,
            )
        raw_item = items[0]
        if _is_provider_error_item(raw_item):
            return _result(
                ok=False,
                error_code="provider_error",
                error_message=_provider_error_detail(raw_item) or "TikTok provider returned an error item",
                retryable=True,
                run_meta=run_meta,
                observed_at=observed_at,
            )
        norm_item = _normalize_tiktok(raw_item, "own_post")
        if not _item_matches_requested_post("tiktok", clean_url, raw_item, norm_item):
            return _result(
                ok=False,
                error_code="post_mismatch",
                error_message="TikTok actor returned a different video id than requested",
                retryable=True,
                run_meta=run_meta,
                observed_at=observed_at,
            )
        views = _optional_int(norm_item.get("views"))
        if views is None:
            return _result(
                ok=False,
                error_code="metric_unavailable",
                error_message="TikTok playCount missing from actor row",
                retryable=True,
                run_meta=run_meta,
                observed_at=observed_at,
            )
        return _result(
            ok=True,
            metrics={
                "actual_views": views,
                "actual_likes": _optional_int(norm_item.get("likes")),
                "actual_comments": _optional_int(norm_item.get("comments")),
                "actual_shares": _optional_int(norm_item.get("shares")),
                "actual_saves": _optional_int(norm_item.get("saves")),
            },
            retryable=False,
            run_meta=run_meta,
            observed_at=observed_at,
        )

    if canonical_platform == "instagram":
        from competitors import refresh_actors, refresh_mapping
        from competitors.apify_client import _call_actor_with_failover, refresh_actor_for

        expected_code = refresh_mapping.post_key("instagram", clean_url)
        if not expected_code:
            return _result(
                ok=False,
                error_code="invalid_url",
                error_message="Instagram post URL is missing a post/reel shortcode",
                retryable=False,
            )

        actor_id = refresh_actor_for("instagram")
        run_input = refresh_actors.run_input("instagram", [clean_url], timeout_sec=120)
        apify_error_code = "empty_dataset"
        apify_error_message = "Instagram refresh actor returned an empty dataset"
        try:
            items = _call_actor_with_failover("instagram", actor_id, run_input, run_meta=run_meta)
            observed_at = run_meta.get("finished_at") or format_utc_iso(clock())
            if items:
                if len(items) == 1 and _is_provider_error_item(items[0]):
                    apify_error_code = "provider_error"
                    apify_error_message = _provider_error_detail(items[0]) or "Instagram provider returned an error item"
                else:
                    matched_row = None
                    returned_codes: list[str] = []
                    for row in items:
                        if not isinstance(row, dict):
                            continue
                        code = refresh_mapping.row_key("instagram", row)
                        if code:
                            returned_codes.append(code)
                        if code == expected_code:
                            matched_row = row
                            break

                    if matched_row is None:
                        apify_error_code = "post_mismatch"
                        got = ",".join(returned_codes[:3]) if returned_codes else "none"
                        apify_error_message = f"Instagram shortcode mismatch: expected {expected_code}, got {got}"
                    elif _is_provider_error_item(matched_row):
                        apify_error_code = "provider_error"
                        apify_error_message = _provider_error_detail(matched_row) or "Instagram provider returned an error item"
                    else:
                        mapped = refresh_mapping.map_instagram(matched_row)
                        views = mapped.get("views")
                        if views is not None:
                            return _result(
                                ok=True,
                                metrics={
                                    "actual_views": views,
                                    "actual_likes": mapped.get("likes"),
                                    "actual_comments": mapped.get("comments"),
                                    "actual_shares": mapped.get("shares"),
                                    "actual_saves": mapped.get("saves"),
                                },
                                retryable=False,
                                run_meta=run_meta,
                                observed_at=observed_at,
                            )
                        apify_error_code = "metric_unavailable"
                        apify_error_message = f"Instagram ig_play_count missing for shortcode {expected_code}"
        except Exception as exc:
            logger.warning("Instagram Apify checkpoint scrape failed for %s: %s", clean_url, exc)
            apify_error_code = "scraper_error"
            apify_error_message = f"{type(exc).__name__}: {exc}"

        return _result(
            ok=False,
            error_code=apify_error_code,
            error_message=apify_error_message,
            retryable=True,
            run_meta=run_meta,
            observed_at=run_meta.get("finished_at") or format_utc_iso(clock()),
        )

    if canonical_platform == "facebook":
        from competitors import refresh_actors, refresh_mapping
        from competitors.apify_client import _call_actor_with_failover, refresh_actor_for

        # The same actor, input and matching the watchlist refresh already uses for Facebook.
        # A short link (fb.watch, /share/) carries no post id: it can only be matched by the
        # exact URL the actor echoes back, and never by guessing.
        expected_key = refresh_mapping.post_key("facebook", clean_url)
        actor_id = refresh_actor_for("facebook")
        run_input = refresh_actors.run_input("facebook", [clean_url], timeout_sec=120)
        try:
            items = _call_actor_with_failover("facebook", actor_id, run_input, run_meta=run_meta)
        except Exception as exc:
            logger.warning("Facebook checkpoint scrape failed for %s: %s", clean_url, _sanitize_error_message(exc))
            return _result(
                ok=False,
                error_code="scraper_error",
                error_message=f"{type(exc).__name__}: {exc}",
                retryable=True,
                run_meta=run_meta,
                observed_at=run_meta.get("finished_at") or format_utc_iso(clock()),
            )

        observed_at = run_meta.get("finished_at") or format_utc_iso(clock())
        rows = [row for row in (items or []) if isinstance(row, dict)]
        if not rows:
            return _result(
                ok=False,
                error_code="empty_dataset",
                error_message="Facebook actor returned an empty dataset",
                retryable=True,
                run_meta=run_meta,
                observed_at=observed_at,
            )

        matched_row = None
        for row in rows:
            key = refresh_mapping.row_key("facebook", row)
            if expected_key:
                # The link names the post: only that post's row counts, never an echo.
                if key == expected_key:
                    matched_row = row
                    break
            elif str(row.get("inputUrl") or "") == clean_url:
                # fb.watch / /share/ / watch?v= links carry no id we can compare.
                matched_row = row
                break
        if matched_row is None:
            got = ",".join(k for k in (refresh_mapping.row_key("facebook", r) for r in rows[:3]) if k) or "none"
            return _result(
                ok=False,
                error_code="post_mismatch",
                error_message=f"Facebook post id mismatch: expected {expected_key or 'unknown'}, got {got}",
                retryable=True,
                run_meta=run_meta,
                observed_at=observed_at,
            )
        if _is_provider_error_item(matched_row):
            return _result(
                ok=False,
                error_code="provider_error",
                error_message=_provider_error_detail(matched_row) or "Facebook provider returned an error item",
                retryable=True,
                run_meta=run_meta,
                observed_at=observed_at,
            )
        mapped = refresh_mapping.map_facebook(matched_row)
        views = mapped.get("views")
        if views is None:
            return _result(
                ok=False,
                error_code="metric_unavailable",
                error_message="Facebook plays missing from actor row",
                retryable=True,
                run_meta=run_meta,
                observed_at=observed_at,
            )
        return _result(
            ok=True,
            metrics={
                "actual_views": views,
                "actual_likes": mapped.get("likes"),
                "actual_comments": mapped.get("comments"),
                # The actor marks shares "displayed" when it could not read them: unknown, not 0.
                "actual_shares": mapped.get("shares") if (mapped.get("precision") or {}).get("shares") == "exact" else None,
                "actual_saves": None,
            },
            retryable=False,
            run_meta=run_meta,
            observed_at=observed_at,
        )

    if canonical_platform == "youtube":
        video_id = _extract_youtube_video_id(clean_url)
        if not video_id or not _YOUTUBE_VIDEO_ID.fullmatch(video_id):
            return _result(
                ok=False,
                error_code="invalid_url",
                error_message="YouTube URL is missing a valid video id",
                retryable=False,
            )
        # The official YouTube Data API (no Apify run, so no Apify cost): statistics only.
        run_meta["cost_usd"] = 0.0
        try:
            from scrapers.youtube.api import _build_service

            service = _build_service()
            response = service.videos().list(part="statistics", id=video_id).execute()
        except Exception as exc:
            logger.warning("YouTube checkpoint fetch failed for %s: %s", video_id, _sanitize_error_message(exc))
            return _result(
                ok=False,
                error_code="scraper_error",
                error_message=f"{type(exc).__name__}: {exc}",
                retryable=True,
                run_meta=run_meta,
                observed_at=format_utc_iso(clock()),
            )

        observed_at = format_utc_iso(clock())
        items = [item for item in ((response or {}).get("items") or []) if isinstance(item, dict)]
        item = next((it for it in items if str(it.get("id") or "") == video_id), None)
        if item is None:
            return _result(
                ok=False,
                error_code="empty_dataset",
                error_message="YouTube returned no video for this id (private, removed or not found)",
                retryable=True,
                run_meta=run_meta,
                observed_at=observed_at,
            )
        stats = item.get("statistics") or {}
        views = _optional_int(stats.get("viewCount"))
        if views is None:
            return _result(
                ok=False,
                error_code="metric_unavailable",
                error_message="YouTube viewCount missing from the statistics",
                retryable=True,
                run_meta=run_meta,
                observed_at=observed_at,
            )
        return _result(
            ok=True,
            metrics={
                "actual_views": views,
                "actual_likes": _optional_int(stats.get("likeCount")),
                "actual_comments": _optional_int(stats.get("commentCount")),
                "actual_shares": None,
                "actual_saves": None,
            },
            retryable=False,
            run_meta=run_meta,
            observed_at=observed_at,
        )

    return _result(
        ok=False,
        error_code="unsupported_platform",
        error_message=f"Unsupported checkpoint platform: {platform}",
        retryable=False,
    )
