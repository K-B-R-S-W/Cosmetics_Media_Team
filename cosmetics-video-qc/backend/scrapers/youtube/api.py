"""
scrapers/youtube/api.py

Fetches YouTube channel video metadata using the official YouTube Data API v3.
No scraping — clean official API, 10,000 units/day free quota.
Includes duration_seconds extraction from contentDetails for Shorts parity.

Install: pip install google-api-python-client
Set: YOUTUBE_API_KEY in .env
"""

import json
import re
import uuid

from config.provider_settings import resolve_provider_value


def _build_service():
    try:
        from googleapiclient.discovery import build
    except ImportError:
        raise ImportError("google-api-python-client required: pip install google-api-python-client")
    api_key = resolve_provider_value("YOUTUBE_API_KEY")
    if not api_key:
        raise ValueError("YOUTUBE_API_KEY not set in .env")
    return build("youtube", "v3", developerKey=api_key)


def _parse_iso8601_duration(raw_str: str | None) -> int | None:
    if not raw_str or not isinstance(raw_str, str):
        return None
    raw_str = raw_str.strip()
    if not raw_str.startswith("PT"):
        return None
    hours = re.search(r"(\d+)H", raw_str)
    mins = re.search(r"(\d+)M", raw_str)
    secs = re.search(r"(\d+)S", raw_str)
    total = 0
    if hours:
        total += int(hours.group(1)) * 3600
    if mins:
        total += int(mins.group(1)) * 60
    if secs:
        total += int(secs.group(1))
    return total if total > 0 else None


def _normalize(item: dict, source_type: str, source_query: str) -> dict:
    snip = item.get("snippet", {})
    stats = item.get("statistics", {})
    vid_id = item.get("id", {}).get("videoId") or item.get("id")
    return {
        "id": str(uuid.uuid4()),
        "platform": "youtube",
        "source_type": source_type,
        "source_query": source_query,
        "post_url": f"https://www.youtube.com/watch?v={vid_id}" if vid_id else None,
        "post_date": snip.get("publishedAt", "")[:10],
        "posted_at": snip.get("publishedAt") or None,
        "content_type_normalized": None,
        "duration_seconds": item.get("duration_seconds"),
        "views": int(stats.get("viewCount", 0)) if stats.get("viewCount") else None,
        "likes": int(stats.get("likeCount", 0)) if stats.get("likeCount") else None,
        "comments": int(stats.get("commentCount", 0)) if stats.get("commentCount") else None,
        "shares": None,
        "saves": None,
        "caption": snip.get("description", "")[:500],
        "hashtags": json.dumps(snip.get("tags", [])),
        "sound_id": None,
    }


def _get_video_stats(service, video_ids: list[str]) -> dict:
    """Batch-fetch statistics and contentDetails (duration) for up to 50 video IDs."""
    if not video_ids:
        return {}
    resp = service.videos().list(
        part="contentDetails,statistics",
        id=",".join(video_ids[:50]),
    ).execute()
    return {
        item["id"]: {
            "statistics": item.get("statistics", {}),
            "duration_seconds": _parse_iso8601_duration(item.get("contentDetails", {}).get("duration")),
        }
        for item in resp.get("items", [])
    }


def fetch_channel_videos(channel_id: str, n: int = 50) -> list[dict]:
    """
    Fetch N most recent videos from a YouTube channel, with view/like/comment stats and duration.
    channel_id: the UC... channel ID (not the @handle — resolve that first).
    """
    try:
        service = _build_service()
        # Get uploads playlist
        ch_resp = service.channels().list(
            part="contentDetails",
            id=channel_id,
        ).execute()
        items = ch_resp.get("items", [])
        if not items:
            print(f"  [YouTube] Channel not found: {channel_id}")
            return []
        uploads_playlist = items[0]["contentDetails"]["relatedPlaylists"]["uploads"]

        # Iterate playlist
        video_items = []
        next_page = None
        while len(video_items) < n:
            params = {"part": "snippet", "playlistId": uploads_playlist, "maxResults": min(50, n)}
            if next_page:
                params["pageToken"] = next_page
            pl_resp = service.playlistItems().list(**params).execute()
            video_items += pl_resp.get("items", [])
            next_page = pl_resp.get("nextPageToken")
            if not next_page:
                break

        video_items = video_items[:n]
        video_ids = [
            v["snippet"]["resourceId"]["videoId"]
            for v in video_items
            if v.get("snippet", {}).get("resourceId", {}).get("videoId")
        ]
        stats_map = _get_video_stats(service, video_ids)

        results = []
        for item in video_items:
            vid_id = item["snippet"]["resourceId"]["videoId"]
            details = stats_map.get(vid_id, {})
            merged = {
                **item,
                "statistics": details.get("statistics", {}),
                "duration_seconds": details.get("duration_seconds"),
            }
            merged["id"] = {"videoId": vid_id}
            results.append(_normalize(merged, "channel", channel_id))

        return results
    except Exception as e:
        print(f"  [YouTube] fetch_channel_videos error for {channel_id}: {e}")
        return []


def fetch_search_videos(query: str, n: int = 20) -> list[dict]:
    """
    Search YouTube for videos matching a query.
    Note: search API costs 100 units per call (vs 1 for list).
    """
    try:
        service = _build_service()
        resp = service.search().list(
            part="snippet",
            q=query,
            type="video",
            maxResults=min(n, 50),
            order="viewCount",
        ).execute()
        items = resp.get("items", [])
        video_ids = [i["id"]["videoId"] for i in items if i.get("id", {}).get("videoId")]
        stats_map = _get_video_stats(service, video_ids)

        results = []
        for item in items:
            vid_id = item["id"]["videoId"]
            details = stats_map.get(vid_id, {})
            merged = {
                **item,
                "statistics": details.get("statistics", {}),
                "duration_seconds": details.get("duration_seconds"),
            }
            results.append(_normalize(merged, "search", query))
        return results
    except Exception as e:
        print(f"  [YouTube] fetch_search_videos error for '{query}': {e}")
        return []
