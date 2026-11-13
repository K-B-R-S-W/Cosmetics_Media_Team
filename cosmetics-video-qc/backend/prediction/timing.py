"""Real-post timing recommendations only.

There are no industry default windows. A day/hour bucket is usable only when it
has at least MIN_TIMING_SAMPLE real posts; otherwise the caller gets a plain
"not enough data" note.
"""
import statistics
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any, Optional

from db.client import get_db
from prediction.retrieval import normalize_platform
from prediction.limits import MIN_TIMING_SAMPLE
from agents.content_types import content_type_predicate

MIN_BUCKET_SAMPLE = MIN_TIMING_SAMPLE


def _parse_timestamp(val: Any) -> Optional[datetime]:
    if not val:
        return None
    if isinstance(val, datetime):
        return val if val.tzinfo else val.replace(tzinfo=timezone.utc)
    s = str(val).strip()
    try:
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        dt = datetime.fromisoformat(s)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except (ValueError, TypeError):
        try:
            return datetime.strptime(s[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc)
        except (ValueError, TypeError):
            return None


def get_timing_fit(
    platform: str = "instagram",
    content_type: str = "product",
    posting_time: Optional[datetime] = None,
) -> dict[str, Any]:
    norm_plat = normalize_platform(platform)
    c_type = str(content_type or "product").strip().lower()

    target_dt = posting_time or datetime.now(timezone.utc)
    if not target_dt.tzinfo:
        target_dt = target_dt.replace(tzinfo=timezone.utc)

    target_weekday = target_dt.strftime("%A")
    target_hour = target_dt.hour
    target_bucket_name = f"{target_weekday} {target_hour:02d}:00-{(target_hour + 1) % 24:02d}:00"

    try:
        db = get_db()
        own_res = (
            db.table("own_posts")
            .select("likes, comments, shares, views, posted_at")
            .eq("platform", norm_plat)
            .or_(content_type_predicate(c_type))
            .execute()
        )
        own_rows = [
            {
                "likes": r.get("likes"),
                "comments": r.get("comments"),
                "shares": r.get("shares"),
                "views": r.get("views"),
                "ts": r.get("posted_at"),
            }
            for r in (own_res.data or [])
        ]

        comp_res = (
            db.table("competitor_posts")
            .select("likes, comments, shares, views, posted_at")
            .eq("platform", norm_plat)
            .or_(content_type_predicate(c_type))
            .execute()
        )
        comp_rows = [
            {
                "likes": r.get("likes"),
                "comments": r.get("comments"),
                "shares": r.get("shares"),
                "views": r.get("views"),
                "ts": r.get("posted_at"),
            }
            for r in (comp_res.data or [])
        ]
    except Exception as e:
        return {
            "bucket": target_bucket_name,
            "sample_size": 0,
            "total_pool_size": 0,
            "avg_engagement_rate_in_bucket": None,
            "percentile_vs_other_buckets": None,
            "note": f"Timing not enough data: could not evaluate the bucket ({e}).",
        }

    all_rows = list(own_rows) + list(comp_rows)
    if not all_rows:
        return {
            "bucket": target_bucket_name,
            "sample_size": 0,
            "total_pool_size": 0,
            "avg_engagement_rate_in_bucket": None,
            "percentile_vs_other_buckets": None,
            "note": f"Not enough data: no historical timestamped posts for {c_type} on {norm_plat}.",
        }

    bucket_rates = defaultdict(list)
    total_valid = 0

    for r in all_rows:
        dt = _parse_timestamp(r["ts"])
        if not dt:
            continue

        views = float(r["views"] or 0)
        if views <= 0:
            continue

        likes = float(r["likes"] or 0)
        comments = float(r["comments"] or 0)
        shares = float(r["shares"] or 0)
        interactions = likes + comments + shares
        rate = interactions / views

        wday = dt.strftime("%A")
        hr = dt.hour
        bucket_rates[(wday, hr)].append(rate)
        total_valid += 1

    target_key = (target_weekday, target_hour)
    target_rates = bucket_rates.get(target_key, [])
    sample_size = len(target_rates)

    if sample_size < MIN_BUCKET_SAMPLE:
        return {
            "bucket": target_bucket_name,
            "sample_size": sample_size,
            "total_pool_size": total_valid,
            "avg_engagement_rate_in_bucket": None,
            "percentile_vs_other_buckets": None,
            "note": (
                f"Not enough data: needs at least {MIN_BUCKET_SAMPLE} posts in "
                f"{target_bucket_name}; found {sample_size}."
            ),
        }

    target_avg = statistics.mean(target_rates)

    bucket_averages = {
        k: statistics.mean(v)
        for k, v in bucket_rates.items()
        if len(v) >= MIN_BUCKET_SAMPLE
    }

    if len(bucket_averages) <= 1:
        percentile = 50.0
    else:
        below_count = sum(1 for avg in bucket_averages.values() if avg < target_avg)
        percentile = round((below_count / (len(bucket_averages) - 1)) * 100.0, 1)

    return {
        "bucket": target_bucket_name,
        "sample_size": sample_size,
        "total_pool_size": total_valid,
        "avg_engagement_rate_in_bucket": round(target_avg, 4),
        "percentile_vs_other_buckets": percentile,
        "note": f"Timing fit: {percentile}th percentile based on {sample_size} historical posts in this window.",
    }


def get_top_timing_windows(
    platform: str = "instagram",
    content_type: str = "product",
    top_n: int = 5,
    db: Any = None,
) -> list[dict[str, Any]]:
    """Rank real (weekday, hour) buckets; never pad with industry defaults."""
    norm_plat = normalize_platform(platform)
    c_type = str(content_type or "product").strip().lower()

    if db is None:
        try:
            db = get_db()
        except Exception:
            return []

    try:
        own_res = (
            db.table("own_posts")
            .select("likes, comments, shares, views, posted_at")
            .eq("platform", norm_plat)
            .or_(content_type_predicate(c_type))
            .execute()
        )
        comp_res = (
            db.table("competitor_posts")
            .select("likes, comments, shares, views, posted_at")
            .eq("platform", norm_plat)
            .or_(content_type_predicate(c_type))
            .execute()
        )

        all_rows = (own_res.data or []) + (comp_res.data or [])
        bucket_rates = defaultdict(list)

        for r in all_rows:
            dt = _parse_timestamp(r.get("posted_at"))
            if not dt:
                continue
            views = float(r.get("views") or 0)
            if views <= 0:
                continue
            interactions = float(r.get("likes") or 0) + float(r.get("comments") or 0) + float(r.get("shares") or 0)
            bucket_rates[(dt.strftime("%A"), dt.hour)].append(interactions / views)

        scored_buckets = []
        for (wday, hr), rates in bucket_rates.items():
            if len(rates) >= MIN_TIMING_SAMPLE:
                avg_rate = statistics.mean(rates)
                bucket_name = f"{wday} {hr:02d}:00-{(hr + 1) % 24:02d}:00"
                scored_buckets.append({
                    "weekday": wday,
                    "hour": hr,
                    "bucket": bucket_name,
                    "avg_engagement_rate": round(avg_rate, 4),
                    "sample_size": len(rates),
                    "is_industry_baseline": False,
                })

        scored_buckets.sort(key=lambda x: x["avg_engagement_rate"], reverse=True)
        return scored_buckets[:top_n]
    except Exception:
        return []
