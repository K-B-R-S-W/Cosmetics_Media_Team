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
        if "/shorts/" in parsed.path:
            return parsed.path.split("/shorts/")[-1].split("/")[0].split("?")[0]
        qs = parse_qs(parsed.query)
        if "v" in qs and qs["v"]:
            return qs["v"][0]
    return None


def refetch_single_post_metrics(platform: str, post_url: str) -> dict[str, int]:
    """
    Fetches exact snapshot engagement and view metrics for a specific post URL.
    Returns normalized dict: {actual_views, actual_likes, actual_comments, actual_shares, actual_saves}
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

        elif norm_plat == "youtube":
            video_id = _extract_youtube_video_id(clean_url)
            if video_id:
                from scrapers.youtube.api import _build_service, _get_video_stats
                service = _build_service()
                stats_dict = _get_video_stats(service, [video_id])
                v_stats = stats_dict.get(video_id, {})
                metrics["actual_views"] = int(v_stats.get("viewCount") or 0)
                metrics["actual_likes"] = int(v_stats.get("likeCount") or 0)
                metrics["actual_comments"] = int(v_stats.get("commentCount") or 0)

    except Exception as e:
        logger.error("Failed to refetch single post metrics for %s on %s: %s", clean_url, platform, e)

    return metrics
