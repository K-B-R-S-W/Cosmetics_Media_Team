import argparse
import uuid
from datetime import datetime, timezone
from db.client import get_db
from worker.identity import make_worker_id

from scrapers.config import get_own_account_handle, is_own_account


def _normalize_hashtags(raw):
    if isinstance(raw, list):
        return raw
    if isinstance(raw, str):
        tags = [t.strip() for t in raw.split() if t.strip()]
        return tags
    return []

def _insert_posts(posts: list[dict], is_own: bool = False, query: str = "", source: str = "") -> int:
    if not posts:
        return 0
    db = get_db()
    count = 0
    records = []
    target_table = "own_posts" if is_own else "competitor_posts"

    for p in posts:
        post_id = p.get("id") or str(uuid.uuid4())
        hashtags = _normalize_hashtags(p.get("hashtags"))
        rec = {
            "id": str(post_id),
            "platform": p.get("platform", "unknown"),
            "post_url": p.get("post_url") or "",
            "post_date": p.get("post_date"),
            "posted_at": p.get("posted_at"),
            "content_type": p.get("content_type_normalized") or p.get("content_type"),
            "duration_seconds": p.get("duration_seconds"),
            "product_category": p.get("product_category_normalized") or p.get("product_category"),
            "caption": p.get("caption") or "",
            "hashtags": hashtags,
            "views": int(p.get("views") or 0),
            "likes": int(p.get("likes") or 0),
            "comments": int(p.get("comments") or 0),
            "shares": int(p.get("shares") or 0),
            "saves": int(p.get("saves") or 0),
        }
        if not is_own:
            comp_name = p.get("competitor_name")
            if not comp_name:
                comp_name = f"trend_{query}" if source in ("hashtag", "search") else query
            rec["competitor_name"] = comp_name
        records.append(rec)

    for rec in records:
        try:
            db.table(target_table).upsert(rec, on_conflict="id").execute()
            count += 1
        except Exception as e:
            print(f"  Insert error for post {rec['id']}: {e}")
    return count

def _log_run(platform: str, source: str, posts_added: int, status: str, error_msg: str | None, started_at: str, run_type: str = "own_account", worker_id: str | None = None):
    try:
        db = get_db()
        finished_at = datetime.now(timezone.utc).isoformat()
        db.table("scraper_runs").insert({
            "id": str(uuid.uuid4()),
            "platform": platform,
            "run_type": run_type,
            "source": source,
            "worker_id": worker_id,
            "posts_added": posts_added,
            "status": status,
            "error_msg": error_msg,
            "started_at": started_at,
            "finished_at": finished_at,
        }).execute()
    except Exception:
        pass

def run(platform: str, source: str, query: str, n: int = 20):
    worker_id = make_worker_id()
    started_at = datetime.now(timezone.utc).isoformat()
    posts = []
    error_msg = None

    own_handle = get_own_account_handle(platform)
    is_own = False
    if source in ("account", "channel") and own_handle:
        clean_q = query.strip().lstrip("@").lower()
        clean_own = own_handle.strip().lstrip("@").lower()
        if clean_q == clean_own:
            is_own = True
    if source in ("account", "channel") and not is_own:
        is_own = is_own_account(platform, query)

    if is_own:
        # P4.4: own-account tracking is off by the user's decision. No scraper is
        # called and nothing is written to own_posts; the run row keeps the audit
        # trail. The tables and columns are untouched.
        print(f"[SKIP] {platform}/{query!r} is the brand's own account; own-account tracking is disabled.")
        _log_run(
            platform,
            query,
            0,
            "skipped",
            "own account tracking disabled",
            started_at,
            run_type="own_account_disabled",
            worker_id=worker_id,
        )
        return {"added": 0, "error": None, "skipped": True}

    run_type = "own_account" if is_own else ("trend_search" if source in ("hashtag", "search") else "competitor_scrape")


    print(f"Scraping {platform}/{source}: {query!r} (n={n}, is_own={is_own})")

    try:
        if platform == "tiktok":
            if source == "hashtag":
                from scrapers.tiktok.downloader import fetch_hashtag_posts
                posts = fetch_hashtag_posts(query, n)
                if not posts:
                    from scrapers.tiktok.hashtag import fetch_hashtag_via_bellingcat
                    posts = fetch_hashtag_via_bellingcat(query, n)
            elif source == "account":
                from scrapers.tiktok.downloader import fetch_account_posts
                posts = fetch_account_posts(query, n)

        elif platform == "instagram":
            if source == "account":
                from scrapers.instagram.downloader import fetch_account_posts
                posts = fetch_account_posts(query, n)
            elif source == "hashtag":
                from scrapers.instagram.downloader import fetch_hashtag_posts
                posts = fetch_hashtag_posts(query, n)

        elif platform == "youtube":
            try:
                from competitors.apify_client import fetch_competitor_posts
                posts = fetch_competitor_posts("youtube", query, n)
            except Exception as apify_err:
                print(f"  [YouTube Apify fallback to Data API]: {apify_err}")
                if source == "channel":
                    from scrapers.youtube.api import fetch_channel_videos
                    posts = fetch_channel_videos(query, n)
                elif source == "search":
                    from scrapers.youtube.api import fetch_search_videos
                    posts = fetch_search_videos(query, n)
        else:
            print(f"  Unknown platform: {platform!r}")

    except Exception as e:
        error_msg = str(e)
        print(f"  [ERROR] Error: {e}")

    if posts:
        try:
            from agents.competitor_classifier import classify_post_caption_full
            for p in posts:
                # P21: None means the API failed; leave the post unclassified.
                res = classify_post_caption_full(p.get("caption"))
                p["content_type_normalized"] = res.get("content_type") if res else None
                p["product_category_normalized"] = res.get("product_category") if res else None
        except Exception:
            pass

    added = _insert_posts(posts, is_own=is_own, query=query, source=source)
    _log_run(platform, query, added, "success" if not error_msg else "error", error_msg, started_at, run_type=run_type, worker_id=worker_id)

    print(f"[OK] Done - {added} posts written to Supabase ({'own_posts' if is_own else 'competitor_posts'})")
    return {"added": added, "error": error_msg}

def main():
    parser = argparse.ArgumentParser(description="Cosmetics.lk platform scraper")
    parser.add_argument("--platform", required=True, choices=["tiktok", "instagram", "youtube"])
    parser.add_argument("--source", required=True, choices=["hashtag", "account", "channel", "search"])
    parser.add_argument("--query", required=True)
    parser.add_argument("--n", type=int, default=20)
    args = parser.parse_args()

    run(args.platform, args.source, args.query, args.n)

if __name__ == "__main__":
    main()
