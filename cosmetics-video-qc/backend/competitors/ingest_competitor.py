import argparse
import json
import logging
import os
import urllib.request
import uuid
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from dotenv import load_dotenv
from db.client import get_db
from competitors.ad_fingerprint import derive_ad_archive_id, normalize_text
from worker.identity import make_worker_id

logger = logging.getLogger("competitors.ingest")


class PartialWriteError(RuntimeError):
    def __init__(self, stage: str, succeeded: int, failures: list[str]):
        super().__init__(f"{stage} partially failed: {len(failures)} write(s) failed")
        self.stage = stage
        self.succeeded = succeeded
        self.failures = failures

_backend_root = Path(__file__).resolve().parent.parent
_env_file = _backend_root / ".env"
if _env_file.exists():
    load_dotenv(_env_file)


def _ping_account_progress() -> None:
    url = os.getenv("HEALTHCHECKS_PROGRESS_URL") or os.getenv("HEALTHCHECK_PROGRESS_URL")
    if not url:
        return
    try:
        urllib.request.urlopen(url, timeout=5).close()
    except Exception as exc:
        logger.warning("Scraper progress healthcheck failed: %s", exc)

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

def _insert_posts(posts: list[dict]) -> int:
    if not posts:
        return 0
    db = get_db()
    count = 0
    failures = []
    for p in posts:
        post_id = p.get("id") or str(uuid.uuid4())
        rec = {
            "id": str(post_id),
            "platform": p.get("platform", "unknown"),
            "competitor_name": p.get("competitor_name", "unknown"),
            "post_url": p.get("post_url") or "",
            "post_date": p.get("post_date"),
            "posted_at": p.get("posted_at"),
            "content_type": p.get("content_type"),
            "duration_seconds": p.get("duration_seconds"),
            "product_category": p.get("product_category"),
            "caption": p.get("caption") or "",
            "hashtags": _normalize_hashtags(p.get("hashtags")),
            "views": int(p.get("views") or 0),
            "likes": int(p.get("likes") or 0),
            "comments": int(p.get("comments") or 0),
            "shares": int(p.get("shares") or 0),
            "saves": int(p.get("saves") or 0),
        }
        try:
            db.table("competitor_posts").upsert(rec, on_conflict="id").execute()
            count += 1
        except Exception:
            failures.append(str(post_id))
            logger.exception("Competitor post write failed", extra={"post_id": str(post_id), "stage": "insert_posts"})
    if failures:
        raise PartialWriteError("insert_posts", count, failures)
    return count

def _insert_ads(ads: list[dict]) -> int:
    if not ads:
        return 0
    db = get_db()
    now = datetime.now(timezone.utc).isoformat()
    records_by_identity: dict[tuple[str, str, str], dict] = {}
    for ad in ads:
        platform = str(ad.get("platform") or "meta").strip().lower()
        competitor_name = str(ad.get("competitor_name") or "").strip()
        archive_id = derive_ad_archive_id({**ad, "platform": platform})
        if not archive_id:
            logger.warning(
                "Skipping ad without a usable provider or synthetic identity",
                extra={"platform": platform, "reason": "missing_competitor_or_content"},
            )
            continue
        rec = {
            "competitor_name": competitor_name or "unknown",
            "platform": platform,
            "ad_archive_id": archive_id,
            "source": ad.get("source", "meta_ad_library"),
            "ad_text": ad.get("ad_text"),
            "ad_format": ad.get("ad_format", "image"),
            "cta_text": ad.get("cta_text"),
            "publisher_platforms": ad.get("publisher_platforms") or [],
            "is_active": ad.get("is_active", True),
            "start_date": ad.get("start_date"),
            "end_date": ad.get("end_date"),
            "reach_estimate": ad.get("reach_estimate"),
            "spend_range": ad.get("spend_range"),
            "budget_tier": ad.get("budget_tier"),
            "country_captured": ad.get("country_captured", "LK"),
            "creative_urls": ad.get("creative_urls") or [],
            "ad_detail_url": ad.get("ad_detail_url"),
            "last_seen_at": now,
        }
        records_by_identity[(normalize_text(competitor_name), platform, archive_id)] = rec
    records = list(records_by_identity.values())
    if not records:
        return 0
    try:
        db.table("competitor_ads").upsert(
            records, on_conflict="platform,ad_archive_id"
        ).execute()
    except Exception:
        logger.exception("Failed to upsert competitor ads", extra={"count": len(records)})
        raise
    return len(records)

def _classify_posts(posts: list[dict]) -> None:
    try:
        from agents.competitor_classifier import classify_post_caption_full
        for p in posts:
            res = classify_post_caption_full(p.get("caption"))
            p["content_type"] = res.get("content_type")
            p["product_category"] = res.get("product_category")
    except Exception as exc:
        logger.warning("Competitor caption classification skipped: %s", exc)

def _already_snapshotted_today(platform: str, competitor_name: str) -> bool:
    try:
        db = get_db()
        today_start = datetime.now(timezone.utc).strftime("%Y-%m-%dT00:00:00Z")
        res = db.table("competitor_account_snapshots").select("id").eq(
            "platform", platform
        ).eq("competitor_name", competitor_name).gte("analyzed_at", today_start).limit(1).execute()
        return bool(res.data)
    except Exception:
        logger.exception(
            "Failed to check existing competitor snapshot",
            extra={"platform": platform, "account": competitor_name, "stage": "snapshot_preflight"},
        )
        raise

def _write_account_snapshot(
    scraper_run_id: str,
    platform: str,
    competitor_name: str,
    posts: list[dict],
    profile_stats: dict | None,
) -> None:
    total_likes = sum((p.get("likes") or 0) for p in posts)
    total_comments = sum((p.get("comments") or 0) for p in posts)

    followers = (profile_stats or {}).get("followers_count")
    if followers:
        rates = [
            (((p.get("likes") or 0) + (p.get("comments") or 0)) / followers)
            for p in posts
        ]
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
        db.table("competitor_account_snapshots").insert({
            "id": str(uuid.uuid4()),
            "scraper_run_id": scraper_run_id,
            "platform": platform,
            "competitor_name": competitor_name,
            "followers_count": followers,
            "following_count": (profile_stats or {}).get("following_count"),
            "post_count": (profile_stats or {}).get("post_count"),
            "total_likes": total_likes,
            "total_comments": total_comments,
            "avg_engagement_rate": avg_engagement_rate,
            "top_hashtags": top_hashtags,
        }).execute()
    except Exception:
        logger.exception("Failed to persist competitor snapshot", extra={"run_id": scraper_run_id})
        raise

def _log_run(platform: str, account: str, posts_added: int, status: str, error_msg: str | None, run_type: str = "competitor", worker_id: str | None = None) -> str:
    run_id = str(uuid.uuid4())
    try:
        db = get_db()
        db.table("scraper_runs").insert({
            "id": run_id,
            "platform": platform,
            "run_type": run_type,
            "source": account,
            "posts_added": posts_added,
            "status": status,
            "error_msg": error_msg,
            "worker_id": worker_id,
            "finished_at": datetime.now(timezone.utc).isoformat(),
        }).execute()
    except Exception:
        logger.exception("Failed to persist scraper run", extra={"run_id": run_id})
        raise
    return run_id

def ingest_competitor(platform: str, account: str, n: int = 25, force: bool = False, worker_id: str | None = None) -> dict:
    worker_id = worker_id or make_worker_id()
    posts = []
    error_msg = None
    profile_stats = None

    logger.info("Fetching competitor data", extra={"platform": platform, "account": account, "limit": n})

    if not force:
        try:
            already_snapshotted = _already_snapshotted_today(platform, account)
        except Exception as exc:
            error_msg = f"snapshot preflight failed: {type(exc).__name__}"
            run_id = _log_run(platform, account, 0, "error", error_msg, worker_id=worker_id)
            return {"added": 0, "error": error_msg, "skipped": False, "run_id": run_id}
        if already_snapshotted:
            logger.info("Skipping account already snapshotted today", extra={"platform": platform, "account": account})
            return {"added": 0, "error": None, "skipped": True, "run_id": None}

    try:
        if platform == "youtube":
            try:
                from competitors.apify_client import fetch_competitor_posts
                posts = fetch_competitor_posts(platform, account, n)
            except Exception as apify_err:
                logger.warning("YouTube Apify failed; using Data API fallback", extra={"platform": platform, "account": account, "error_type": type(apify_err).__name__})
                from scrapers.youtube.api import fetch_channel_videos
                raw = fetch_channel_videos(account, n)
                posts = [{**p, "competitor_name": account} for p in raw]

        else:
            from competitors.apify_client import fetch_competitor_posts
            posts = fetch_competitor_posts(platform, account, n)
            if platform == "instagram":
                from competitors.apify_client import fetch_instagram_profile_stats
                profile_stats = fetch_instagram_profile_stats(account)

        _classify_posts(posts)

    except Exception as e:
        error_msg = str(e)
        logger.exception("Competitor fetch failed", extra={"platform": platform, "account": account})

    try:
        added = _insert_posts(posts)
    except PartialWriteError as exc:
        added = exc.succeeded
        error_msg = error_msg or str(exc)
    status = "success" if not error_msg else ("partial" if added else "error")
    run_id = _log_run(platform, account, added, status, error_msg, worker_id=worker_id)
    if not error_msg:
        try:
            _write_account_snapshot(run_id, platform, account, posts, profile_stats)
        except Exception as exc:
            error_msg = f"snapshot persistence failed: {type(exc).__name__}"
            db = get_db()
            db.table("scraper_runs").update({
                "status": "partial" if added else "error",
                "error_msg": error_msg,
                "finished_at": datetime.now(timezone.utc).isoformat(),
            }).eq("id", run_id).execute()

    logger.info("Competitor ingestion finished", extra={"platform": platform, "account": account, "posts_added": added, "status": status})
    return {"added": added, "error": error_msg, "run_id": run_id}

def ingest_competitor_ads(platform: str, account: str, n: int = 25, worker_id: str | None = None) -> dict:
    worker_id = worker_id or make_worker_id()
    ads = []
    error_msg = None

    logger.info("Fetching competitor ads", extra={"platform": platform, "account": account, "limit": n})
    try:
        from competitors.apify_client import fetch_competitor_ads
        ads = fetch_competitor_ads(platform, account, n)
    except Exception as e:
        error_msg = str(e)
        logger.exception("Competitor ad fetch failed", extra={"platform": platform, "account": account})

    try:
        added = _insert_ads(ads)
    except Exception as exc:
        added = 0
        error_msg = error_msg or str(exc)
    status = "success" if not error_msg else ("partial" if added else "error")
    run_id = _log_run(platform, account, added, status, error_msg, run_type="competitor_ads", worker_id=worker_id)
    logger.info("Competitor ad ingestion finished", extra={"platform": platform, "account": account, "ads_added": added, "status": status})
    return {"added": added, "error": error_msg, "run_id": run_id}

def _active_targets() -> list[tuple[str, str]]:
    db = get_db()
    targets = []
    rows = db.table("competitors").select("platform, handle").eq("is_active", True).execute().data or []
    for r in rows:
        p = r.get("platform")
        h = r.get("handle")
        if p and h:
            targets.append((p, h))

    if not targets:
        ig_env = os.getenv("COMPETITOR_ACCOUNTS_INSTAGRAM", "")
        tt_env = os.getenv("COMPETITOR_ACCOUNTS_TIKTOK", "")
        fb_env = os.getenv("COMPETITOR_ACCOUNTS_FACEBOOK", "")
        for h in [x.strip() for x in ig_env.split(",") if x.strip()]:
            targets.append(("instagram", h))
        for h in [x.strip() for x in tt_env.split(",") if x.strip()]:
            targets.append(("tiktok", h))
        for h in [x.strip() for x in fb_env.split(",") if x.strip()]:
            targets.append(("facebook", h))

    return targets

def ingest_all_active_competitors(n: int = 25, force: bool = False, include_ads: bool = False, worker_id: str | None = None) -> dict:
    worker_id = worker_id or make_worker_id()
    batch_run_id = str(uuid.uuid4())
    db = get_db()
    db.table("scraper_runs").insert({
        "id": batch_run_id,
        "platform": "all",
        "run_type": "competitor",
        "source": "active targets pending",
        "posts_added": 0,
        "status": "running",
        "worker_id": worker_id,
        "started_at": datetime.now(timezone.utc).isoformat(),
    }).execute()
    try:
        targets = _active_targets()
    except Exception as exc:
        error_msg = f"active target load failed: {type(exc).__name__}"
        db.table("scraper_runs").update({
            "status": "error",
            "error_msg": error_msg,
            "finished_at": datetime.now(timezone.utc).isoformat(),
        }).eq("id", batch_run_id).execute()
        return {
            "accounts": 0, "posts_added": 0, "ads_added": 0, "skipped": 0,
            "errors": [error_msg], "analysis_error": None, "run_id": batch_run_id,
        }
    results = {
        "accounts": len(targets),
        "posts_added": 0,
        "ads_added": 0,
        "skipped": 0,
        "errors": [],
        "analysis_error": None,
    }
    last_run_id = None

    try:
        for platform, handle in targets:
            try:
                try:
                    r = ingest_competitor(platform, handle, n, force=force, worker_id=worker_id)
                    if r.get("skipped"):
                        results["skipped"] += 1
                    results["posts_added"] += r.get("added", 0)
                    if r.get("error"):
                        results["errors"].append(f"{platform}/@{handle}: {r['error']}")
                    if r.get("run_id"):
                        last_run_id = r["run_id"]
                except Exception as e:
                    results["errors"].append(f"{platform}/@{handle}: {e}")

                if include_ads and platform in ("instagram", "tiktok", "facebook"):
                    try:
                        ad_platform = "meta" if platform in ("instagram", "facebook") else "tiktok"
                        ad_res = ingest_competitor_ads(ad_platform, handle, n, worker_id=worker_id)
                        results["ads_added"] += ad_res.get("added", 0)
                        if ad_res.get("error"):
                            results["errors"].append(f"ads:{platform}/@{handle}: {ad_res['error']}")
                    except Exception as e:
                        results["errors"].append(f"ads:{platform}/@{handle}: {e}")
            finally:
                _ping_account_progress()

        if last_run_id:
            try:
                from agents.competitor import generate_competitor_analysis
                generate_competitor_analysis(last_run_id)
            except Exception as e:
                results["analysis_error"] = str(e)
                results["errors"].append(f"analysis: {e}")
    finally:
        db = get_db()
        total_added = results["posts_added"] + results["ads_added"]
        status = "success" if not results["errors"] else ("partial" if total_added > 0 else "error")
        err_msg = "; ".join(results["errors"][:3]) if results["errors"] else None
        db.table("scraper_runs").update({
            "source": f"{len(targets)} accounts",
            "posts_added": total_added,
            "status": status,
            "error_msg": err_msg,
            "finished_at": datetime.now(timezone.utc).isoformat(),
        }).eq("id", batch_run_id).execute()

    return results

def main():
    parser = argparse.ArgumentParser(description="Ingest competitor post and ad data.")
    parser.add_argument("--platform", choices=["instagram", "tiktok", "youtube", "facebook", "meta"])
    parser.add_argument("--account", default="", help="Account handle (Instagram/TikTok) or channel ID (YouTube)")
    parser.add_argument("--channel", default="", help="YouTube channel ID (alias for --account)")
    parser.add_argument("--n", type=int, default=25)
    parser.add_argument("--force", action="store_true", help="Re-scrape even if already snapshotted today")
    parser.add_argument("--ads", action="store_true", help="Scrape competitor active ad creative and library disclosures")
    parser.add_argument("--all", action="store_true", help="Scrape every active competitor from the competitors table")
    args = parser.parse_args()

    if args.all:
        result = ingest_all_active_competitors(args.n, force=args.force, include_ads=args.ads)
        print(f"[OK] Done - {result['posts_added']} posts & {result['ads_added']} ads across {result['accounts']} accounts "
              f"({result['skipped']} skipped, {len(result['errors'])} errors)")
        return

    if not args.platform:
        parser.error("--platform is required unless --all is given")

    account = args.account or args.channel
    if not account and args.platform != "facebook":
        parser.error("--account is required for non-Facebook platforms")

    if args.ads:
        ingest_competitor_ads(args.platform, account, args.n)
    else:
        ingest_competitor(args.platform, account, args.n, force=args.force)

if __name__ == "__main__":
    main()
