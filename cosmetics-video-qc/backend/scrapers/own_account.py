import json
import uuid
from collections import Counter
from datetime import datetime, timezone
from db.client import get_db
from scrapers.config import get_own_account_handle

OWN_ACCOUNT_LABEL = "cosmetics.lk"

def _normalize_hashtags(raw):
    if isinstance(raw, list):
        return raw
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, list):
                return parsed
        except Exception:
            pass
        return [t.strip() for t in raw.split() if t.strip()]
    return []

def _insert_scraped_posts(posts: list[dict]) -> int:
    if not posts:
        return 0
    db = get_db()
    count = 0
    records = []
    for p in posts:
        post_id = p.get("id") or str(uuid.uuid4())
        hashtags = _normalize_hashtags(p.get("hashtags"))
        records.append({
            "id": str(post_id),
            "platform": p.get("platform", "unknown"),
            "post_url": p.get("post_url") or "",
            "post_date": p.get("post_date"),
            "posted_at": p.get("posted_at"),
            "content_type": p.get("content_type_normalized"),
            "duration_seconds": p.get("duration_seconds"),
            "product_category": p.get("product_category_normalized") or p.get("product_category"),
            "caption": p.get("caption") or "",
            "hashtags": hashtags,
            "views": int(p.get("views") or 0),
            "likes": int(p.get("likes") or 0),
            "comments": int(p.get("comments") or 0),
            "shares": int(p.get("shares") or 0),
            "saves": int(p.get("saves") or 0),
        })

    for rec in records:
        try:
            db.table("own_posts").upsert(rec, on_conflict="id").execute()
            count += 1
        except Exception as e:
            print(f"  Insert error for post {rec['id']}: {e}")
    return count

def _classify_posts(posts: list[dict]) -> None:
    try:
        from agents.competitor_classifier import classify_post_caption_full
        for p in posts:
            # P21: None means the API failed; leave the post unclassified.
            res = classify_post_caption_full(p.get("caption"))
            p["content_type_normalized"] = res.get("content_type") if res else None
            p["product_category_normalized"] = res.get("product_category") if res else None
    except Exception:
        pass

def _write_own_snapshot(scraper_run_id: str, platform: str, posts: list[dict], profile_stats: dict | None) -> None:
    total_likes = sum((p.get("likes") or 0) for p in posts)
    total_comments = sum((p.get("comments") or 0) for p in posts)

    followers = (profile_stats or {}).get("followers_count")
    if followers:
        rates = [((p.get("likes") or 0) + (p.get("comments") or 0)) / followers for p in posts]
        avg_engagement_rate = sum(rates) / len(rates) if rates else None
    else:
        avg_engagement_rate = None

    hashtag_counter = Counter()
    for p in posts:
        tags = _normalize_hashtags(p.get("hashtags"))
        hashtag_counter.update(t.lower().strip("#") for t in tags if t)
    top_hashtags = [tag for tag, _ in hashtag_counter.most_common(15)]

    try:
        db = get_db()
        db.table("own_account_snapshots").insert({
            "id": str(uuid.uuid4()),
            "scraper_run_id": scraper_run_id,
            "platform": platform,
            "competitor_name": OWN_ACCOUNT_LABEL,
            "followers_count": followers,
            "following_count": (profile_stats or {}).get("following_count"),
            "post_count": (profile_stats or {}).get("post_count"),
            "total_likes": total_likes,
            "total_comments": total_comments,
            "avg_engagement_rate": avg_engagement_rate,
            "top_hashtags": top_hashtags,
        }).execute()
    except Exception:
        pass

def _log_run(platform: str, source: str, posts_added: int, status: str, error_msg: str | None) -> str:
    run_id = str(uuid.uuid4())
    try:
        db = get_db()
        db.table("scraper_runs").insert({
            "id": run_id,
            "platform": platform,
            "run_type": "own_account",
            "source": source,
            "posts_added": posts_added,
            "status": status,
            "error_msg": error_msg,
            "finished_at": datetime.now(timezone.utc).isoformat(),
        }).execute()
    except Exception:
        pass
    return run_id

def run_own_account_scrape(platform: str, n: int = 25, use_apify_for_instagram: bool = False) -> dict:
    handle = get_own_account_handle(platform)
    if not handle:
        return {"added": 0, "error": f"No own-account handle configured for {platform} - set it in Settings."}

    posts: list[dict] = []
    error_msg = None
    profile_stats = None

    print(f"Scraping own account: {platform}/@{handle} (n={n})")

    try:
        if platform == "instagram" and not use_apify_for_instagram:
            from scrapers.instagram.downloader import fetch_account_posts
            posts = fetch_account_posts(handle, n)
        else:
            from competitors.apify_client import fetch_own_account_posts
            raw = fetch_own_account_posts(platform, handle, n)
            posts = [{
                "id": p["id"],
                "platform": p["platform"],
                "source_type": "account",
                "source_query": handle,
                "post_url": p.get("post_url"),
                "post_date": p.get("post_date"),
                "content_type_normalized": None,
                "duration_seconds": p.get("duration_seconds"),
                "views": p.get("views"),
                "likes": p.get("likes"),
                "comments": p.get("comments"),
                "shares": p.get("shares"),
                "saves": p.get("saves"),
                "caption": p.get("caption"),
                "hashtags": p.get("hashtags"),
                "sound_id": p.get("sound_id"),
            } for p in raw]
            if platform == "instagram":
                from competitors.apify_client import fetch_instagram_profile_stats
                profile_stats = fetch_instagram_profile_stats(handle)

        _classify_posts(posts)

    except Exception as e:
        error_msg = str(e)
        print(f"  [ERROR] Error: {e}")

    added = _insert_scraped_posts(posts)
    run_id = _log_run(platform, handle, added, "success" if not error_msg else "error", error_msg)
    if not error_msg:
        _write_own_snapshot(run_id, platform, posts, profile_stats)

    print(f"[OK] Done - {added} own-account posts written to Supabase")
    return {"added": added, "error": error_msg}
