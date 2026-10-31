"""
scrapers/instagram/downloader.py

Wraps instaloader to pull public post metadata from Instagram.
Install: pip install instaloader

Strategy:
  - Uses a dedicated scraper account (NOT the brand's main account) per spec 11
  - Session is saved to disk and reused to avoid repeated logins
  - Randomized delays between posts (human-mimicking)
  - Retrieves metadata only — no media downloaded
"""

import json
import random
import time
import uuid

from scrapers.config import (
    DELAY_MAX_SEC,
    DELAY_MIN_SEC,
    INSTAGRAM_PASSWORD,
    INSTAGRAM_SESSION_FILE,
    INSTAGRAM_USERNAME,
)


def _delay():
    time.sleep(random.uniform(DELAY_MIN_SEC, DELAY_MAX_SEC))


def _get_loader():
    """Return a logged-in instaloader.Instaloader instance."""
    try:
        import instaloader
    except ImportError:
        raise ImportError("instaloader is required: pip install instaloader")

    L = instaloader.Instaloader(
        download_videos=False,
        download_video_thumbnails=False,
        download_geotags=False,
        download_comments=False,
        save_metadata=False,
        compress_json=False,
        quiet=True,
    )
    try:
        L.load_session_from_file(INSTAGRAM_USERNAME, INSTAGRAM_SESSION_FILE)
    except Exception:
        if INSTAGRAM_USERNAME and INSTAGRAM_PASSWORD:
            L.login(INSTAGRAM_USERNAME, INSTAGRAM_PASSWORD)
            L.save_session_to_file(INSTAGRAM_SESSION_FILE)
    return L


def _normalize_post(post, source_type: str, source_query: str) -> dict:
    hashtags = list(post.caption_hashtags) if post.caption_hashtags else []
    return {
        "id": str(uuid.uuid4()),
        "platform": "instagram",
        "source_type": source_type,
        "source_query": source_query,
        "post_url": f"https://www.instagram.com/p/{post.shortcode}/",
        "post_date": str(post.date_utc.date()) if post.date_utc else None,
        "posted_at": post.date_utc.isoformat() if post.date_utc else None,
        "content_type_normalized": None,
        "views": post.video_view_count if post.is_video else None,
        "likes": post.likes,
        "comments": post.comments,
        "shares": None,   # Instagram doesn't expose shares
        "saves": None,
        "caption": post.caption[:500] if post.caption else "",
        "hashtags": json.dumps(hashtags),
        "sound_id": None,
    }


def fetch_account_posts(username: str, n: int = 20) -> list[dict]:
    """Fetch N recent posts from a public Instagram account."""
    try:
        import instaloader
        L = _get_loader()
        profile = instaloader.Profile.from_username(L.context, username)
        results = []
        for post in profile.get_posts():
            if len(results) >= n:
                break
            results.append(_normalize_post(post, "account", username))
            _delay()
        return results
    except Exception as e:
        print(f"  [Instagram] fetch_account_posts error for @{username}: {e}")
        return []


def fetch_hashtag_posts(hashtag: str, n: int = 20) -> list[dict]:
    """Fetch N recent posts from a public Instagram hashtag."""
    try:
        import instaloader
        L = _get_loader()
        posts = instaloader.Hashtag.from_name(L.context, hashtag).get_posts()
        results = []
        for post in posts:
            if len(results) >= n:
                break
            results.append(_normalize_post(post, "hashtag", hashtag))
            _delay()
        return results
    except Exception as e:
        print(f"  [Instagram] fetch_hashtag_posts error for #{hashtag}: {e}")
        return []


def fetch_single_post_by_shortcode(shortcode: str) -> dict | None:
    try:
        import instaloader
        L = _get_loader()
        post = instaloader.Post.from_shortcode(L.context, shortcode)
        if not post:
            return None
        return _normalize_post(post, "single_post", shortcode)
    except Exception as e:
        print(f"  [Instagram] fetch_single_post_by_shortcode error for {shortcode}: {e}")
        return None

