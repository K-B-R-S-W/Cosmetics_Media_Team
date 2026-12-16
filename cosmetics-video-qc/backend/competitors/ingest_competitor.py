import argparse
import json
import logging
import os
import re
import time
import urllib.request
import uuid
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from dotenv import load_dotenv
from db.client import get_db
from competitors.ad_fingerprint import derive_ad_archive_id, normalize_text
from competitors.apify_client import (
    _count_or_none,
    _filter_by_date_range,
    is_apify_quota_error,
)
from competitors.preview_cache import cache_post_thumbnail
from worker.identity import make_worker_id

logger = logging.getLogger("competitors.ingest")


def _is_network_error(exc: BaseException) -> bool:
    name = type(exc).__name__
    message = str(exc).lower()
    return name in {
        "ConnectError", "ConnectTimeout", "ReadTimeout", "RemoteProtocolError",
    } or "getaddrinfo" in message or "name or service not known" in message


def _fetch_with_retry(call, *, attempts: int = 3):
    """P37: a transient DNS/connect failure on one target is retried, not fatal."""
    for attempt in range(1, attempts + 1):
        try:
            return call()
        except Exception as exc:
            if not _is_network_error(exc) or attempt == attempts:
                raise
            logger.warning(
                "Transient network error on competitor fetch (%s); attempt %d/%d",
                type(exc).__name__, attempt, attempts,
            )
            time.sleep(2 ** (attempt - 1))

# Platforms whose ad library is scraped, mapped to the ad workload they use.
AD_PLATFORMS = {"instagram": "meta", "facebook": "meta", "tiktok": "tiktok"}


def ad_platform_for(platform: str) -> str | None:
    """Return the ad-library platform for a post platform, or None when unsupported."""
    return AD_PLATFORMS.get((platform or "").strip().lower())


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

def _clean_date(value) -> str | None:
    """Return a YYYY-MM-DD string for a DATE column, or None (never an empty string)."""
    raw = str(value or "").strip()
    if len(raw) < 10:
        return None
    candidate = raw[:10]
    try:
        datetime.strptime(candidate, "%Y-%m-%d")
    except ValueError:
        return None
    return candidate


def _clean_timestamp(value) -> str | None:
    """Return a timestamp string for a TIMESTAMPTZ column, or None (never an empty string)."""
    raw = str(value or "").strip()
    return raw or None


def _existing_posts(db, urls: list[str], external_ids: list[str] | None = None) -> dict[str, dict]:
    """The stored rows for these URLs (and external ids), so a re-scan can fill values.

    W7: a re-fetched Instagram post can arrive under ``/reels/`` when the stored row
    says ``/reel/``, or with a differing query string, so URL equality alone is not
    enough. Rows are additionally matched on ``external_id`` when the column exists;
    the lookup degrades silently on a database that has not received migration 029.
    """
    existing: dict[str, dict] = {}
    columns = (
        "id,post_url,thumbnail_url,media_urls,media_type,preview_cache_key,preview_cache_url,"
        "caption,likes,comments,shares,views,saves,duration_seconds,content_type,"
        "product_category,hashtags,posted_at,post_date,thumbnail_cache_status,external_id"
    )
    for start in range(0, len(urls), 100):
        chunk = urls[start:start + 100]
        try:
            rows = (
                db.table("competitor_posts")
                .select(columns)
                .in_("post_url", chunk)
                .execute()
                .data
                or []
            )
        except Exception:
            # Safe fallback for a database that has not received the additive P7 columns.
            logger.exception("Could not read the full existing post row", extra={"stage": "insert_posts"})
            try:
                rows = (
                    db.table("competitor_posts")
                    .select("id,post_url,caption,likes,comments,shares")
                    .in_("post_url", chunk)
                    .execute()
                    .data
                    or []
                )
            except Exception:
                logger.exception("Could not check existing post URLs", extra={"stage": "insert_posts"})
                continue
        for row in rows:
            if row.get("post_url"):
                existing[str(row["post_url"])] = row
            if row.get("external_id"):
                existing[f"ext:{row['external_id']}"] = row

    wanted = [value for value in (external_ids or []) if value]
    for start in range(0, len(wanted), 100):
        chunk = wanted[start:start + 100]
        try:
            rows = (
                db.table("competitor_posts")
                .select(columns)
                .in_("external_id", chunk)
                .execute()
                .data
                or []
            )
        except Exception:
            # Migration 029 not applied yet: URL matching still works.
            logger.info("external_id lookup skipped (column missing?)", extra={"stage": "insert_posts"})
            break
        for row in rows:
            if row.get("external_id"):
                existing[f"ext:{row['external_id']}"] = row
            if row.get("post_url"):
                existing[str(row["post_url"])] = row
    return existing


def _empty_value(value) -> bool:
    if value is None:
        return True
    if isinstance(value, str) and not value.strip():
        return True
    if isinstance(value, (list, dict)) and not value:
        return True
    if isinstance(value, (int, float)) and value == 0:
        return True
    return False


def _merge_existing_post(db, existing: dict, post: dict, post_url: str) -> bool:
    """Fill ONLY empty fields on an existing row; never overwrite a non-empty value."""
    patch = {}
    for field in ("thumbnail_url", "media_type", "preview_cache_key", "preview_cache_url"):
        if _empty_value(existing.get(field)) and not _empty_value(post.get(field)):
            patch[field] = post.get(field)
    if _empty_value(existing.get("media_urls")) and not _empty_value(post.get("media_urls")):
        patch["media_urls"] = post.get("media_urls")
    if _empty_value(existing.get("caption")) and not _empty_value(post.get("caption")):
        patch["caption"] = post.get("caption")
    for field in ("likes", "comments", "shares", "views", "saves", "duration_seconds"):
        if _empty_value(existing.get(field)) and post.get(field) is not None:
            patch[field] = post.get(field)
    # Growth tracking: the live counters follow the NEWEST reported value, so 100 likes can
    # become 1,000,000. A positive stored count is never replaced by a missing or zero
    # value (platforms hide and reset counts), and every other field keeps "fill if empty".
    try:
        from competitors.post_metrics import counter_patch, COUNTER_FIELDS

        for field, value in counter_patch(existing, post).items():
            if field in COUNTER_FIELDS and patch.get(field) != value:
                patch[field] = value
    except Exception:  # noqa: BLE001 - history must never break a capture
        logger.exception("Live counter update skipped", extra={"post_url": post_url})
    for field in ("content_type", "product_category"):
        if _empty_value(existing.get(field)) and not _empty_value(post.get(field)):
            patch[field] = post.get(field)
    if _empty_value(existing.get("hashtags")) and not _empty_value(post.get("hashtags")):
        patch["hashtags"] = _normalize_hashtags(post.get("hashtags"))
    # P9 STEP 3c: a null posted_at is filled from the post date (the Real Cosmetics TikTok
    # row had a date but no timestamp, which sorted it to the bottom of the feed).
    if _empty_value(existing.get("posted_at")):
        fill = _clean_timestamp(post.get("posted_at")) or _clean_timestamp(post.get("post_date"))
        if fill:
            patch["posted_at"] = fill
    # P9 STEP 3a: only a row whose cache download failed is retried; a cached one is kept.
    if existing.get("thumbnail_cache_status") == "failed" and post.get("thumbnail_url"):
        cached = cache_post_thumbnail({**post, "post_url": post_url})
        if cached.get("preview_cache_key"):
            patch["preview_cache_key"] = cached["preview_cache_key"]
            patch["preview_cache_url"] = cached.get("preview_cache_url")
            patch["thumbnail_cache_status"] = cached.get("thumbnail_cache_status")
    if ("thumbnail_cache_status" not in patch
            and _empty_value(existing.get("preview_cache_key")) and post.get("thumbnail_url")):
        cached = cache_post_thumbnail({**post, "post_url": post_url})
        if cached.get("preview_cache_key"):
            patch["preview_cache_key"] = cached["preview_cache_key"]
            patch["preview_cache_url"] = cached.get("preview_cache_url")
        patch["thumbnail_cache_status"] = cached.get("thumbnail_cache_status")
        if cached.get("thumbnail_retry_at"):
            patch["thumbnail_retry_at"] = cached["thumbnail_retry_at"]
    if not patch:
        return False
    db.table("competitor_posts").update(patch).eq("id", existing["id"]).execute()
    return True


def _insert_posts(posts: list[dict]) -> int:
    if not posts:
        return 0
    db = get_db()
    count = 0
    failures = []
    skipped = 0
    urls = [str(p.get("post_url") or "").strip() for p in posts if str(p.get("post_url") or "").strip()]
    # W7: match on the stable external id too, so a URL variant is the same post.
    ext_ids = [str(p.get("external_id") or "").strip() for p in posts if str(p.get("external_id") or "").strip()]
    existing_posts = _existing_posts(db, list(dict.fromkeys(urls)), list(dict.fromkeys(ext_ids)))
    for p in posts:
        post_id = p.get("id") or str(uuid.uuid4())
        post_url = str(p.get("post_url") or "").strip()
        if not post_url:
            skipped += 1
            logger.warning(
                "Skipping competitor item without a post URL",
                extra={"post_id": str(post_id), "platform": p.get("platform", "unknown"), "stage": "insert_posts"},
            )
            continue
        external = str(p.get("external_id") or "").strip()
        existing = existing_posts.get(f"ext:{external}") if external else None
        if existing is None:
            existing = existing_posts.get(post_url)
        if existing:
            try:
                _merge_existing_post(db, existing, p, post_url)
            except Exception:
                logger.exception("Competitor post merge failed", extra={"post_url": post_url, "stage": "insert_posts"})
            skipped += 1
            continue
        cached = cache_post_thumbnail({**p, "post_url": post_url})
        rec = {
            "id": str(post_id),
            "platform": p.get("platform", "unknown"),
            "competitor_name": p.get("competitor_name", "unknown"),
            "post_url": post_url,
            "external_id": external or None,
            "post_date": _clean_date(p.get("post_date")),
            "posted_at": _clean_timestamp(p.get("posted_at")),
            "content_type": p.get("content_type"),
            "media_type": p.get("media_type"),
            "thumbnail_url": p.get("thumbnail_url"),
            "media_urls": p.get("media_urls") or [],
            "preview_cache_key": cached.get("preview_cache_key"),
            "preview_cache_url": cached.get("preview_cache_url"),
            "thumbnail_cache_status": cached.get("thumbnail_cache_status"),
            "thumbnail_retry_at": cached.get("thumbnail_retry_at"),
            "duration_seconds": p.get("duration_seconds"),
            "product_category": p.get("product_category"),
            "caption": p.get("caption") or "",
            "hashtags": _normalize_hashtags(p.get("hashtags")),
            # P6 STEP 1b: a missing or negative count is unknown (NULL), never 0 or -1.
            "views": _count_or_none(p.get("views")),
            "likes": _count_or_none(p.get("likes")),
            "comments": _count_or_none(p.get("comments")),
            "shares": _count_or_none(p.get("shares")),
            "saves": _count_or_none(p.get("saves")),
        }
        try:
            db.table("competitor_posts").upsert(rec, on_conflict="id").execute()
            count += 1
        except Exception:
            failures.append(str(post_id))
            logger.exception("Competitor post write failed", extra={"post_id": str(post_id), "stage": "insert_posts"})
    if failures:
        raise PartialWriteError("insert_posts", count, failures)
    if skipped:
        logger.info("Competitor ingest skipped or merged existing items", extra={"skipped": skipped, "stage": "insert_posts"})
    return count


def _insert_posts_with_history(posts: list[dict], *, run_id: str | None, followers: int | None = None) -> int:
    """`_insert_posts`, then one metric snapshot per post holding THIS run's numbers.

    The snapshot is written after the upsert so every post has an id, and its failure can
    never lose the capture itself (the helper logs instead of raising).
    """
    added = _insert_posts(posts)
    if not posts:
        return added
    try:
        from competitors.post_metrics import append_post_snapshots

        db = get_db()
        urls = list(dict.fromkeys(str(p.get("post_url") or "").strip() for p in posts if p.get("post_url")))
        ids_by_url: dict[str, str] = {}
        for start in range(0, len(urls), 100):
            chunk = urls[start:start + 100]
            rows = db.table("competitor_posts").select("id,post_url").in_("post_url", chunk).execute().data or []
            for row in rows:
                if row.get("post_url"):
                    ids_by_url[str(row["post_url"])] = str(row["id"])
        followers_by_name = {}
        for post in posts:
            name = str(post.get("competitor_name") or "")
            if name and followers:
                followers_by_name[name] = followers
        append_post_snapshots(
            db,
            posts,
            ids_by_url=ids_by_url,
            source="scan",
            run_id=run_id,
            followers_by_name=followers_by_name,
        )
    except Exception:
        logger.exception("Post metric history skipped", extra={"stage": "insert_posts"})
    return added

def _insert_ads(ads: list[dict], *, insert_only: bool = False) -> int:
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
            # P4.1 STEP 3: only what the payload/query said, never a default country.
            "country_captured": ad.get("country_captured"),
            "creative_urls": ad.get("creative_urls") or [],
            "ad_detail_url": ad.get("ad_detail_url"),
            "metrics": ad.get("metrics"),
            "raw_json": ad.get("raw_json"),
            "last_seen_at": now,
        }
        records_by_identity[(normalize_text(competitor_name), platform, archive_id)] = rec
    records = list(records_by_identity.values())
    if not records:
        return 0
    try:
        db.table("competitor_ads").upsert(
            records, on_conflict="platform,ad_archive_id", ignore_duplicates=insert_only,
        ).execute()
    except Exception:
        logger.exception("Failed to upsert competitor ads", extra={"count": len(records)})
        raise
    return len(records)

def _normalise_account_key(value: str) -> str:
    """A comparable key for a handle or profile URL.

    `competitor_account_snapshots.competitor_name` stores whatever string the scraper was
    called with: sometimes ``angelsbeauty.lk``, sometimes
    ``https://www.instagram.com/angelsbeauty.lk``. The old resume rule compared the brand
    name to that column, so it never matched and every rerun paid again (P18 finding).
    """
    raw = str(value or "").strip().lower()
    if not raw:
        return ""
    raw = raw.split("?", 1)[0].split("#", 1)[0].rstrip("/")
    raw = re.sub(r"^https?://", "", raw)
    raw = re.sub(r"^www\.", "", raw)
    host, _, tail = raw.partition("/")
    if host.endswith(("instagram.com", "tiktok.com", "facebook.com", "youtube.com")):
        raw = tail
    raw = raw.strip("/")
    raw = re.sub(r"^(channel/|c/|user/|p/)", "", raw)
    return raw.lstrip("@")


def _already_snapshotted_today(platform: str, competitor_name: str) -> bool:
    """True when this handle/URL was snapshotted on this platform in the last 24 hours.

    Rolling 24 hours, not a calendar-day compare, and normalised on both sides so a URL
    and a bare handle are the same account (P18 follow-up).
    """
    try:
        db = get_db()
        since = (datetime.now(timezone.utc) - timedelta(hours=24)).isoformat()
        res = db.table("competitor_account_snapshots").select("competitor_name").eq(
            "platform", platform
        ).gte("analyzed_at", since).execute()
        target = _normalise_account_key(competitor_name)
        return any(
            _normalise_account_key(row.get("competitor_name")) == target
            for row in (res.data or [])
        )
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

def ingest_competitor(
    platform: str,
    account: str,
    n: int = 30,
    force: bool = False,
    worker_id: str | None = None,
    competitor_name: str | None = None,
    allow_own: bool = False,
    days: int | None = None,
) -> dict:
    """Scrape one competitor account and store its posts.

    ``competitor_name`` is the brand the posts belong to (P5 STEP 2). It used to be the
    account string, so ``competitor_posts.competitor_name`` held a URL and the Organic Feed
    showed the URL instead of the brand.
    """
    worker_id = worker_id or make_worker_id()
    posts = []
    error_msg = None
    profile_stats = None
    label = str(competitor_name or "").strip() or account
    from_date = None
    if days is not None:
        try:
            days_int = int(days)
        except (TypeError, ValueError):
            days_int = 0
        if days_int > 0:
            from_date = (datetime.now(timezone.utc) - timedelta(days=days_int)).date()

    # P18: an explicit is_own brand is a first-class target; the legacy own tables still
    # guard everything else.
    if not allow_own and _is_own_target(platform, account):
        # P20a: name the reason so a skipped own brand is debuggable. An is_own=true
        # competitors row comes through allow_own=True and never reaches this branch.
        logger.info(
            "Skipping own account: handle matches the own-account config and competitors.is_own is false",
            extra={"platform": platform, "account": account},
        )
        return {"added": 0, "error": None, "skipped": True, "run_id": None, "fetched": 0, "skipped_items": 0}

    logger.info("Fetching competitor data", extra={"platform": platform, "account": account, "limit": n})


    if not force:
        try:
            already_snapshotted = _already_snapshotted_today(platform, account)
        except Exception as exc:
            error_msg = f"snapshot preflight failed: {type(exc).__name__}"
            run_id = _log_run(platform, account, 0, "error", error_msg, worker_id=worker_id)
            return {"added": 0, "error": error_msg, "skipped": False, "run_id": run_id, "fetched": 0, "skipped_items": 0}
        if already_snapshotted:
            logger.info("Skipping account already snapshotted today", extra={"platform": platform, "account": account})
            return {"added": 0, "error": None, "skipped": True, "run_id": None, "fetched": 0, "skipped_items": 0}

    quota_exhausted = False
    apify_quota_hit = False
    try:
        if platform == "youtube":
            try:
                from competitors.apify_client import fetch_competitor_posts
                posts = _fetch_with_retry(lambda: fetch_competitor_posts(
                    platform, account, n, competitor_name=label, allow_own=allow_own, from_date=from_date,
                ))
            except Exception as apify_err:
                apify_quota_hit = is_apify_quota_error(apify_err)
                logger.warning("YouTube Apify failed; using Data API fallback", extra={"platform": platform, "account": account, "error_type": type(apify_err).__name__})
                from scrapers.youtube.api import fetch_channel_videos
                raw = fetch_channel_videos(account, n)
                posts = _filter_by_date_range(
                    [{**p, "competitor_name": label} for p in raw], from_date, None,
                )

        else:
            from competitors.apify_client import fetch_competitor_posts
            posts = _fetch_with_retry(lambda: fetch_competitor_posts(
                platform, account, n, competitor_name=label, allow_own=allow_own, from_date=from_date,
            ))
            if platform == "instagram":
                from competitors.apify_client import fetch_instagram_profile_stats
                profile_stats = fetch_instagram_profile_stats(account)

    except Exception as e:
        error_msg = str(e)
        quota_exhausted = apify_quota_hit or is_apify_quota_error(e)
        logger.exception("Competitor fetch failed", extra={"platform": platform, "account": account})
    else:
        if apify_quota_hit:
            quota_exhausted = True
            error_msg = error_msg or "Apify credit exhausted; remaining targets skipped"

    # P18/P32: persist the paid fetch FIRST. Caption classification has been removed, so the
    # rows keep whatever content_type/product_category the source supplied (usually NULL).
    # A Gemini stall or a process kill can no longer throw away posts that Apify already
    # charged for; the worst case is a row with no content_type until the reclassifier runs.
    try:
        added = _insert_posts_with_history(
            posts,
            run_id=worker_id,
            followers=(profile_stats or {}).get("followers_count") if platform == "instagram" else None,
        )
    except PartialWriteError as exc:
        added = exc.succeeded
        error_msg = error_msg or str(exc)

    fetched = len(posts)
    skipped_items = max(0, fetched - added)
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
    return {
        "added": added,
        "error": error_msg,
        "run_id": run_id,
        "skipped": False,
        "fetched": fetched,
        "skipped_items": skipped_items,
        "quota_exhausted": quota_exhausted,
    }

def ingest_competitor_ads(platform: str, account: str, n: int = 25, worker_id: str | None = None, allow_own: bool = False, insert_only: bool = False) -> dict:
    worker_id = worker_id or make_worker_id()
    ads = []
    error_msg = None

    # P18: an explicit is_own brand is a first-class target; the legacy own tables still
    # guard everything else.
    if not allow_own and _is_own_target(platform, account):
        logger.info(
            "Skipping own account ads: handle matches the own-account config and competitors.is_own is false",
            extra={"platform": platform, "account": account},
        )
        return {"added": 0, "error": None, "skipped": True, "run_id": None}

    logger.info("Fetching competitor ads", extra={"platform": platform, "account": account, "limit": n})
    quota_exhausted = False
    try:
        from competitors.apify_client import fetch_competitor_ads
        ads = fetch_competitor_ads(platform, account, n)
    except Exception as e:
        error_msg = str(e)
        quota_exhausted = is_apify_quota_error(e)
        logger.exception("Competitor ad fetch failed", extra={"platform": platform, "account": account})

    try:
        added = _insert_ads(ads, insert_only=insert_only)
    except Exception as exc:
        added = 0
        error_msg = error_msg or str(exc)
    status = "success" if not error_msg else ("partial" if added else "error")
    run_id = _log_run(platform, account, added, status, error_msg, run_type="competitor_ads", worker_id=worker_id)
    logger.info("Competitor ad ingestion finished", extra={"platform": platform, "account": account, "ads_added": added, "status": status})
    return {"added": added, "error": error_msg, "run_id": run_id, "quota_exhausted": quota_exhausted}

def _active_targets() -> list[dict]:
    """One target per brand per platform, from the competitors table.

    P5 STEP 2: a brand can have more than one row for the same platform (two legacy rows
    kept a bare handle such as ``janetsl``/``spaceylon`` next to the real profile link).
    Scraping both produced empty runs and duplicate attribution, so only the BEST row per
    brand+platform is used: a real platform URL first, then a bare handle.
    """
    db = get_db()
    targets: list[dict] = []
    rows = (
        db.table("competitors")
        .select("name,platform,handle,profile_url,is_active,is_own")
        .eq("is_active", True)
        .execute()
        .data
        or []
    )

    def rank(row: dict) -> int:
        link = str(row.get("profile_url") or "")
        return 2 if link.startswith("http") else (1 if link else 0)

    best: dict[tuple[str, str], dict] = {}
    for r in rows:
        p = str(r.get("platform") or "").strip().lower()
        h = str(r.get("profile_url") or r.get("handle") or "").strip()
        name = str(r.get("name") or "").strip()
        # "website" is a brand with no social links (Settings); there is nothing to scrape.
        if not p or not h or p == "website" or p.startswith("removed:"):
            continue
        key = (name.lower(), p)
        current = best.get(key)
        if current is None or rank(r) > rank(current["row"]):
            best[key] = {"row": r, "platform": p, "handle": h, "name": name, "is_own": bool(r.get("is_own"))}

    for entry in best.values():
        targets.append({"platform": entry["platform"], "handle": entry["handle"], "name": entry["name"], "is_own": entry["is_own"]})

    if not targets:
        ig_env = os.getenv("COMPETITOR_ACCOUNTS_INSTAGRAM", "")
        tt_env = os.getenv("COMPETITOR_ACCOUNTS_TIKTOK", "")
        fb_env = os.getenv("COMPETITOR_ACCOUNTS_FACEBOOK", "")
        for p, env in (("instagram", ig_env), ("tiktok", tt_env), ("facebook", fb_env)):
            for h in [x.strip() for x in env.split(",") if x.strip()]:
                targets.append({"platform": p, "handle": h, "name": h})

    return _without_own_accounts(targets)


def _without_own_accounts(targets: list[dict]) -> list[dict]:
    """Keep explicit ``competitors.is_own`` brands; guard legacy rows from own-account leaks.

    P18: our own brands are now first-class scan targets (Settings > Our brands sets
    ``is_own``), so they must go through the normal Scan Trends run. The legacy own-account
    tables/label still guard every other row against accidentally scraping our accounts.
    """
    try:
        from scrapers.config import is_own_account, own_account_handles

        own = own_account_handles()
        return [
            t for t in targets
            if t.get("is_own") is True or not is_own_account(t["platform"], t["handle"], own)
        ]
    except Exception:
        return targets


def _is_own_target(platform: str, account: str, allow_own: bool = False) -> bool:
    if allow_own:
        return False
    try:
        from scrapers.config import is_own_account

        return is_own_account(platform, account)
    except Exception:
        return False



def ingest_all_active_competitors(
    n: int = 30,
    force: bool = False,
    include_ads: bool = False,
    include_posts: bool = True,
    worker_id: str | None = None,
    batch_run_id: str | None = None,
    only_own: bool = False,
    days: int | None = None,
    on_progress=None,
) -> dict:
    """Scrape every active target once.

    ``batch_run_id`` lets a caller reuse a queued ``scraper_runs`` row (the worker and
    the on-demand runner do this) instead of creating a second row for the same run.
    """
    worker_id = worker_id or make_worker_id()
    owns_run_row = batch_run_id is None
    batch_run_id = batch_run_id or str(uuid.uuid4())
    db = get_db()
    if owns_run_row:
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
        if only_own:
            # P25: only our brands (Settings > Our brands) are scanned.
            targets = [target for target in targets if target.get("is_own")]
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
            "per_target": [],
        }
    results = {
        "accounts": len(targets),
        "posts_added": 0,
        "ads_added": 0,
        "skipped": 0,
        "errors": [],
        "analysis_error": None,
        "per_target": [],
        "cancelled": False,
        "stopped_reason": None,
        "skipped_targets": 0,
    }

    from competitors.scan_progress import PHASE_SAVING, format_target_label

    def _emit_progress(done: int, total: int, label: str) -> None:
        if on_progress is None:
            return
        try:
            on_progress(done, total, label)
        except Exception:
            pass

    def _target_label(item: dict) -> str:
        return format_target_label(item.get("name") or item.get("handle"), item.get("platform"))

    if targets:
        _emit_progress(0, len(targets), _target_label(targets[0]))
    else:
        _emit_progress(0, 0, "")

    completed_targets = 0
    try:
        for index, target in enumerate(targets):
            if _cancel_requested(db, batch_run_id):
                results["cancelled"] = True
                results["skipped_targets"] = len(targets) - index
                logger.info("Scanner stop requested; stopping before the next target", extra={"run_id": batch_run_id})
                break
            platform = target["platform"]
            handle = target["handle"]
            name = target.get("name") or handle
            detail = {
                "competitor": name,
                "platform": platform,
                "account": handle,
                "posts_added": 0,
                "posts_skipped": 0,
                "ads_added": 0,
                "skipped": False,
                "error": None,
            }
            quota_stop = False
            try:
                if include_posts:
                    try:
                        r = ingest_competitor(
                            platform, handle, n, force=force, worker_id=worker_id, competitor_name=name,
                            allow_own=bool(target.get("is_own")), days=days,
                        )
                        if r.get("skipped"):
                            results["skipped"] += 1
                            detail["skipped"] = True
                        results["posts_added"] += r.get("added", 0)
                        detail["posts_added"] = r.get("added", 0)
                        detail["posts_skipped"] = r.get("skipped_items", 0)
                        if r.get("error"):
                            results["errors"].append(f"{name} ({platform}/@{handle}): {r['error']}")
                            detail["error"] = r["error"]
                        if r.get("quota_exhausted") or is_apify_quota_error(r.get("error") or ""):
                            results["stopped_reason"] = "apify_credit_exhausted"
                            results["skipped_targets"] = len(targets) - index - 1
                            quota_stop = True
                    except Exception as e:
                        results["errors"].append(f"{name} ({platform}/@{handle}): {e}")
                        detail["error"] = str(e)
                        if is_apify_quota_error(e):
                            results["stopped_reason"] = "apify_credit_exhausted"
                            results["skipped_targets"] = len(targets) - index - 1
                            quota_stop = True

                ad_platform = ad_platform_for(platform) if include_ads else None
                if ad_platform and not quota_stop:
                    try:
                        ad_res = ingest_competitor_ads(ad_platform, handle, n, worker_id=worker_id, allow_own=bool(target.get("is_own")))
                        results["ads_added"] += ad_res.get("added", 0)
                        detail["ads_added"] = ad_res.get("added", 0)
                        if ad_res.get("error"):
                            results["errors"].append(f"ads: {name} ({platform}/@{handle}): {ad_res['error']}")
                            detail["error"] = detail["error"] or ad_res["error"]
                        if ad_res.get("quota_exhausted") or is_apify_quota_error(ad_res.get("error") or ""):
                            results["stopped_reason"] = "apify_credit_exhausted"
                            results["skipped_targets"] = len(targets) - index - 1
                            quota_stop = True
                    except Exception as e:
                        results["errors"].append(f"ads: {name} ({platform}/@{handle}): {e}")
                        detail["error"] = detail["error"] or str(e)
                        if is_apify_quota_error(e):
                            results["stopped_reason"] = "apify_credit_exhausted"
                            results["skipped_targets"] = len(targets) - index - 1
                            quota_stop = True
            finally:
                results["per_target"].append(detail)
                completed_targets = index + 1
                next_label = (
                    _target_label(targets[index + 1])
                    if (index + 1 < len(targets) and not quota_stop)
                    else _target_label(target)
                )
                _emit_progress(completed_targets, len(targets), next_label)
                _ping_account_progress()
            if quota_stop:
                break

    finally:
        if on_progress is not None and hasattr(on_progress, "update"):
            try:
                on_progress.update(
                    PHASE_SAVING,
                    done=completed_targets,
                    total=len(targets),
                    force=True,
                )
            except Exception:
                pass
        if on_progress is not None and hasattr(on_progress, "mark_done"):
            try:
                on_progress.mark_done(done=completed_targets, total=len(targets))
            except Exception:
                pass
        db = get_db()
        total_added = results["posts_added"] + results["ads_added"]
        if results["cancelled"]:
            status = "partial"
        else:
            status = "success" if not results["errors"] else ("partial" if total_added > 0 else "error")
        err_msg = "; ".join(results["errors"][:3]) if results["errors"] else None
        existing_details = {}
        try:
            rows = (
                db.table("scraper_runs")
                .select("details")
                .eq("id", batch_run_id)
                .limit(1)
                .execute()
                .data
                or []
            )
            raw_details = rows[0].get("details") if rows else {}
            if isinstance(raw_details, str):
                raw_details = json.loads(raw_details)
            if isinstance(raw_details, dict):
                existing_details = raw_details
        except Exception:
            existing_details = {}
        details = {**existing_details, "per_target": results["per_target"]}
        if results["cancelled"]:
            details["cancelled"] = True
        if results["stopped_reason"]:
            details["stopped_reason"] = results["stopped_reason"]
            details["skipped_targets"] = results["skipped_targets"]
        payload = {
            "posts_added": total_added,
            "status": status,
            "error_msg": err_msg,
            "finished_at": datetime.now(timezone.utc).isoformat(),
            "details": details,
        }
        if owns_run_row:
            payload["source"] = f"{len(targets)} accounts"
        try:
            db.table("scraper_runs").update(payload).eq("id", batch_run_id).execute()
        except Exception:
            # Safe fallback for a database that has not received the additive details
            # column yet: the run still finishes with its aggregate numbers.
            payload.pop("details", None)
            db.table("scraper_runs").update(payload).eq("id", batch_run_id).execute()

    return results

def _get_tokens(workload: str) -> tuple[str, str]:
    from competitors.apify_client import _get_tokens as _resolve
    return _resolve(workload)


def _token_state(workload: str) -> tuple[str, bool]:
    """Return (primary key name, whether a token resolves). Never returns a token value."""
    key_name = f"APIFY_API_TOKEN_{workload.upper()}"
    try:
        slot1, slot2 = _get_tokens(workload)
        return key_name, bool(slot1 or slot2)
    except Exception:
        return key_name, False


def build_scrape_plan(
    platform: str | None = None,
    account: str = "",
    n: int = 30,
    all_active: bool = False,
    include_ads: bool = False,
    only_own: bool = False,
    days: int | None = None,
) -> list[dict]:
    """Describe what a live ingest would scrape. Calls no Apify actor and writes nothing."""
    targets = _active_targets() if all_active else _without_own_accounts(
        [{"platform": platform, "handle": account, "name": account}]
    )
    if only_own:
        # P25: only our brands (Settings > Our brands) are planned/scanned.
        targets = [target for target in targets if target.get("is_own")]


    plan = []
    for target in targets:
        target_platform, handle = target["platform"], target["handle"]
        if not target_platform or not handle:
            continue
        entry = {
            "platform": target_platform,
            "account": handle,
            "planned_posts": int(n),
            "planned_ads": 0,
            "ad_platform": None,
            "ad_key_name": None,
            "ad_token_set": None,
            "post_key_name": None,
            "post_token_set": None,
            "snapshot_today": None,
        }
        if target_platform == "youtube":
            entry["post_key_name"], entry["post_token_set"] = _token_state("youtube")
            entry["fallback_key_name"] = "YOUTUBE_API_KEY"
            try:
                from config.provider_settings import resolve_provider_value
                entry["fallback_token_set"] = bool(resolve_provider_value("YOUTUBE_API_KEY"))
            except Exception:
                entry["fallback_token_set"] = False
        else:
            entry["post_key_name"], entry["post_token_set"] = _token_state(target_platform)

        ad_platform = ad_platform_for(target_platform) if include_ads else None
        if ad_platform:
            entry["ad_platform"] = ad_platform
            entry["planned_ads"] = int(n)
            entry["ad_key_name"], entry["ad_token_set"] = _token_state(
                "meta_ads" if ad_platform == "meta" else "tiktok_ads"
            )

        try:
            entry["snapshot_today"] = _already_snapshotted_today(target_platform, handle)
        except Exception:
            entry["snapshot_today"] = None
        if entry["snapshot_today"]:
            entry["planned_posts"] = 0
            entry["planned_ads"] = 0
        plan.append(entry)
    return plan


def print_scrape_plan(plan: list[dict]) -> None:
    """Print the dry-run plan (names and counts only; never a key value)."""
    posts_by_platform: dict[str, int] = {}
    ads_by_platform: dict[str, int] = {}
    print("[DRY-RUN] No Apify actor is called and nothing is written.")
    for entry in plan:
        skip_note = " (already snapshotted today; use --force)" if entry["snapshot_today"] else ""
        token_note = f"{entry['post_key_name']} {'set' if entry['post_token_set'] else 'EMPTY'}"
        if entry.get("fallback_key_name"):
            fallback_state = "set" if entry.get("fallback_token_set") else "EMPTY"
            token_note += f", {entry['fallback_key_name']} {fallback_state}"
        ads_note = " ads=none"
        if entry["ad_platform"]:
            ad_state = "set" if entry["ad_token_set"] else "EMPTY"
            ads_note = (
                f" ads={entry['planned_ads']} ({entry['ad_platform']}, "
                f"{entry['ad_key_name']} {ad_state})"
            )
        print(
            f"[DRY-RUN] platform={entry['platform']} account={entry['account']} "
            f"posts={entry['planned_posts']}{ads_note} token: {token_note}{skip_note}"
        )
        posts_by_platform[entry["platform"]] = posts_by_platform.get(entry["platform"], 0) + entry["planned_posts"]
        if entry["ad_platform"]:
            ads_by_platform[entry["ad_platform"]] = ads_by_platform.get(entry["ad_platform"], 0) + entry["planned_ads"]
    print(f"[DRY-RUN] planned posts per platform: {posts_by_platform} total={sum(posts_by_platform.values())}")
    print(f"[DRY-RUN] planned ads per platform: {ads_by_platform} total={sum(ads_by_platform.values())}")


def _posts_per_account() -> int:
    try:
        return max(1, int(os.getenv("COMPETITOR_POSTS_PER_ACCOUNT", "30")))
    except (TypeError, ValueError):
        return 30


def normalize_scrape_days(value) -> int | None:
    try:
        days = int(value)
    except (TypeError, ValueError):
        return None
    return days if days > 0 else None


def _cancel_requested(db, batch_run_id: str | None) -> bool:
    if not batch_run_id:
        return False
    try:
        rows = (
            db.table("scraper_runs")
            .select("details")
            .eq("id", batch_run_id)
            .limit(1)
            .execute()
            .data
            or []
        )
        details = rows[0].get("details") if rows else {}
        if isinstance(details, str):
            details = json.loads(details)
        return isinstance(details, dict) and details.get("cancel_requested") is True
    except Exception:
        return False

def run_scraper_run(run_id: str) -> dict:
    """Claim ONE queued ``scraper_runs`` row and run the organic scan for it.

    This is the on-demand path behind "Scan Trends Now": the frontend queues the row and
    launches this module detached, exactly like the ad check. The worker's
    ``claim_next_scraper_run`` RPC and this update are both guarded by ``status='queued'``,
    so whichever process claims first wins and the other exits without work.
    """
    db = get_db()
    worker_id = make_worker_id()
    now = datetime.now(timezone.utc).isoformat()
    db.table("scraper_runs").update({
        "status": "running",
        "started_at": now,
        "worker_id": worker_id,
    }).eq("id", run_id).eq("status", "queued").execute()

    rows = (
        db.table("scraper_runs")
        .select("id,status,worker_id,run_type,details")
        .eq("id", run_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    if not rows or rows[0].get("status") != "running" or rows[0].get("worker_id") != worker_id:
        return {"claimed": False, "run_id": run_id}

    run_type = str(rows[0].get("run_type") or "competitor_posts")
    include_ads = run_type in ("competitor_ads", "ads")
    details = rows[0].get("details") if isinstance(rows[0].get("details"), dict) else {}
    days = normalize_scrape_days(details.get("days"))
    include_posts = details.get("include_posts", True) is not False
    from competitors.scan_progress import PHASE_STARTING, ScraperProgress

    progress = ScraperProgress(db, run_id)
    progress.update(PHASE_STARTING, force=True)
    try:
        result = ingest_all_active_competitors(
            n=_posts_per_account(),
            force=True,
            include_ads=include_ads,
            include_posts=include_posts,
            worker_id=worker_id,
            batch_run_id=run_id,
            days=days,
            on_progress=progress,
        )
        return {"claimed": True, **result}
    except Exception as exc:
        progress.close()
        try:
            db.table("scraper_runs").update({
                "status": "error",
                "error_msg": f"{type(exc).__name__}: {exc}",
                "finished_at": datetime.now(timezone.utc).isoformat(),
            }).eq("id", run_id).execute()
        except Exception:
            logger.exception("Failed to record the on-demand scan failure", extra={"run_id": run_id})
        raise


def main():
    parser = argparse.ArgumentParser(description="Ingest competitor post and ad data.")
    parser.add_argument("--platform", choices=["instagram", "tiktok", "youtube", "facebook", "meta"])
    parser.add_argument("--account", default="", help="Account handle (Instagram/TikTok) or channel ID (YouTube)")
    parser.add_argument("--channel", default="", help="YouTube channel ID (alias for --account)")
    parser.add_argument(
        "--name",
        default="",
        help="Brand name the posts belong to (P5 STEP 2); defaults to the account string",
    )
    parser.add_argument("--n", type=int, default=_posts_per_account())
    parser.add_argument("--force", action="store_true", help="Re-scrape even if already snapshotted today")
    parser.add_argument("--allow-own", action="store_true", help="Scan an explicit is_own brand (Settings > Our brands)")
    parser.add_argument("--ads", action="store_true", help="Scrape competitor active ad creative and library disclosures")
    parser.add_argument("--insert-only", action="store_true", help="Never update an existing ad row (ON CONFLICT DO NOTHING)")
    parser.add_argument("--all", action="store_true", help="Scrape every active competitor from the competitors table")
    parser.add_argument("--only-own", action="store_true", help="With --all, scan only is_own rows (Settings > Our brands)")
    parser.add_argument("--days", type=int, default=None, help="Keep only posts newer than N days (P33 weekly window)")
    parser.add_argument(
        "--run-id",
        default="",
        help="Claim and run one queued scraper_runs row (the on-demand Scan Trends Now path)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print what would be scraped (counts and key names only) and exit; calls no Apify actor and writes nothing",
    )
    args = parser.parse_args()

    if args.run_id:
        print(json.dumps(run_scraper_run(args.run_id), default=str))
        return

    if args.all or args.only_own:
        if args.dry_run or args.only_own:
            print_scrape_plan(build_scrape_plan(
                n=args.n, all_active=True, include_ads=args.ads, only_own=args.only_own, days=args.days,
            ))
            if args.dry_run:
                return
        result = ingest_all_active_competitors(
            args.n, force=args.force, include_ads=args.ads, only_own=args.only_own, days=args.days,
        )
        print(f"[OK] Done - {result['posts_added']} posts & {result['ads_added']} ads across {result['accounts']} accounts "
              f"({result['skipped']} skipped, {len(result['errors'])} errors)")
        return

    if not args.platform:
        parser.error("--platform is required unless --all is given")

    account = args.account or args.channel
    if not account and args.platform != "facebook":
        parser.error("--account is required for non-Facebook platforms")

    if args.dry_run:
        print_scrape_plan(
            build_scrape_plan(platform=args.platform, account=account, n=args.n, include_ads=args.ads)
        )
        return

    if args.ads:
        result = ingest_competitor_ads(args.platform, account, args.n, allow_own=args.allow_own)
        # P18: a failed ad capture must not look like a success to a wrapper (the Meta
        # path raised "needs the page link" and the old CLI exited 0 with no output).
        if result.get("error"):
            print(f"[FAIL] {result.get('added', 0)} ads added (run {result.get('run_id')}) "
                  f"error={result.get('error')}")
            return 1
        print(f"[OK] {result.get('added', 0)} ads added (run {result.get('run_id')})")
        return 0
    else:
        result = ingest_competitor(
            args.platform, account, args.n, force=args.force, competitor_name=args.name or None, allow_own=args.allow_own,
        )
        print(f"[OK] {result.get('added', 0)} posts added (run {result.get('run_id')}) "
              f"error={result.get('error')}")

if __name__ == "__main__":
    raise SystemExit(main())
