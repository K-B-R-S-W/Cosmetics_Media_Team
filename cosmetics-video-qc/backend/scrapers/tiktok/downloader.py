"""
scrapers/tiktok/downloader.py

Fetches TikTok post metadata via the Apify actor clockworks/free-tiktok-scraper,
on TikTok's own dedicated Apify account (separate from the Instagram Apify
account used in competitors/apify_client.py).

Install: pip install apify-client
Set APIFY_API_TOKEN_TIKTOK in .env.

Replaces the earlier self-hosted Douyin_TikTok_Download_API approach, which
was getting blocked by TikTok's bot-check (CAPTCHA/HTML instead of JSON).
Apify runs and maintains the scraping infrastructure on their end.

Only post metadata is retrieved - no video files downloaded.
"""

import json
import os
import uuid

APIFY_API_TOKEN_TIKTOK = os.getenv("APIFY_API_TOKEN_TIKTOK", "")
ACTOR_ID = "clockworks/free-tiktok-scraper"


def _get_client():
    try:
        from apify_client import ApifyClient
    except ImportError:
        raise ImportError("apify-client required: pip install apify-client")
    if not APIFY_API_TOKEN_TIKTOK:
        raise ValueError("APIFY_API_TOKEN_TIKTOK not set in .env")
    return ApifyClient(APIFY_API_TOKEN_TIKTOK)


def _normalize(item: dict, source_type: str, source_query: str) -> dict:
    """Normalize an Apify TikTok item to the scraped_posts schema."""
    stats = item.get("stats", item.get("statistics", {}))
    music = item.get("musicMeta", item.get("music", {})) or {}
    hashtags = [
        t.get("hashtagName") or t.get("title", "")
        for t in item.get("hashtags", item.get("textExtra", []))
    ]

    return {
        "id": str(uuid.uuid4()),
        "platform": "tiktok",
        "source_type": source_type,
        "source_query": source_query,
        "post_url": item.get("webVideoUrl") or item.get("shareUrl"),
        "post_date": str(item.get("createTimeISO") or item.get("createTime", ""))[:10],
        "content_type_normalized": None,   # classified later
        "views": stats.get("playCount") or stats.get("play_count"),
        "likes": stats.get("diggCount") or stats.get("digg_count"),
        "comments": stats.get("commentCount") or stats.get("comment_count"),
        "shares": stats.get("shareCount") or stats.get("share_count"),
        "saves": stats.get("collectCount") or stats.get("collect_count"),
        "caption": str(item.get("text") or item.get("desc", ""))[:500],
        "hashtags": json.dumps([h for h in hashtags if h]),
        "sound_id": str(music.get("musicId") or music.get("id", "")) or None,
    }


def _run(run_input: dict, source_type: str, source_query: str, n: int) -> list[dict]:
    client = _get_client()
    print(f"  [TikTok/Apify] Running {ACTOR_ID} ({source_type}={source_query}, n={n})...")
    run = client.actor(ACTOR_ID).call(run_input=run_input)
    items = list(client.dataset(run["defaultDatasetId"]).iterate_items())

    results = []
    for item in items[:n]:
        try:
            results.append(_normalize(item, source_type, source_query))
        except Exception as e:
            print(f"  [TikTok/Apify] normalize error: {e}")
    return results


def fetch_post(url: str) -> dict | None:
    """Fetch metadata for a single TikTok post URL."""
    try:
        results = _run({"postURLs": [url], "resultsPerPage": 1}, "url", url, n=1)
        return results[0] if results else None
    except Exception as e:
        print(f"  [TikTok/Apify] fetch_post error for {url}: {e}")
        return None


def fetch_hashtag_posts(hashtag: str, n: int = 20) -> list[dict]:
    """Fetch N recent posts for a hashtag."""
    try:
        return _run(
            {"hashtags": [hashtag.lstrip("#")], "resultsPerPage": n},
            "hashtag", hashtag, n=n,
        )
    except Exception as e:
        print(f"  [TikTok/Apify] fetch_hashtag_posts error for #{hashtag}: {e}")
        return []


def fetch_account_posts(username: str, n: int = 20) -> list[dict]:
    """Fetch N recent posts from a public TikTok account."""
    handle = username if username.startswith("@") else f"@{username}"
    try:
        return _run(
            {"profiles": [handle], "resultsPerPage": n},
            "account", username, n=n,
        )
    except Exception as e:
        print(f"  [TikTok/Apify] fetch_account_posts error for @{username}: {e}")
        return []
