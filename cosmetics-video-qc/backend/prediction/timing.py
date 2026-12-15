"""Real-post timing recommendations only.

There are no industry default windows. A day/hour bucket is usable only when it
has at least MIN_TIMING_SAMPLE real posts; otherwise the caller gets a plain
"not enough data" note.
"""
import statistics
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any, Optional

from competitors.scope import drop_excluded, excluded_social_names
from db.client import get_db
from prediction.retrieval import normalize_platform
from prediction.limits import MIN_TIMING_SAMPLE
from agents.content_types import content_type_predicate

MIN_BUCKET_SAMPLE = MIN_TIMING_SAMPLE
_WEEKDAYS_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
_WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]


def _format_bucket_sri_lanka(weekday: str, hour: int) -> str:
    try:
        day_idx = _WEEKDAYS_FULL.index(weekday)
    except ValueError:
        return f"{weekday} {hour:02d}:00-{(hour + 1) % 24:02d}:00"
    start_lk = hour * 60 + 330
    end_lk = start_lk + 60
    lk_day = _WEEKDAYS_SHORT[(day_idx + (start_lk // 1440)) % 7]
    s_h, s_m = divmod(start_lk % 1440, 60)
    e_h, e_m = divmod(end_lk % 1440, 60)
    return f"{lk_day} {s_h:02d}:{s_m:02d}–{e_h:02d}:{e_m:02d} (Sri Lanka time)"


def score_timing_buckets(
    buckets: list[dict[str, Any]],
    min_sample: int = MIN_TIMING_SAMPLE,
) -> list[dict[str, Any]]:
    """Score UTC (weekday, hour) buckets on the 0.90-1.10 percentile scale."""
    qualifying: list[dict[str, Any]] = []
    for item in buckets or []:
        rates = [float(v) for v in (item.get("rates") or []) if v is not None]
        if len(rates) < min_sample:
            continue
        avg_rate = statistics.mean(rates)
        wday = item.get("weekday", "")
        hr = int(item.get("hour", 0))
        bucket_name = item.get("bucket") or f"{wday} {hr:02d}:00-{(hr + 1) % 24:02d}:00"
        qualifying.append({
            "weekday": wday,
            "hour": hr,
            "bucket": bucket_name,
            "sample_size": len(rates),
            "avg_rate": avg_rate,
        })

    count = len(qualifying)
    scored: list[dict[str, Any]] = []
    for entry in qualifying:
        if count <= 1:
            percentile = 50.0
        else:
            below_count = sum(1 for other in qualifying if other["avg_rate"] < entry["avg_rate"])
            percentile = round((below_count / (count - 1)) * 100.0, 1)
        timing_score = round(0.9 + (percentile / 100.0) * 0.2, 4)
        scored.append({
            "weekday": entry["weekday"],
            "hour": entry["hour"],
            "bucket": entry["bucket"],
            "avg_engagement_rate": round(entry["avg_rate"], 4),
            "sample_size": entry["sample_size"],
            "percentile_vs_other_buckets": percentile,
            "timing_score": timing_score,
            "is_industry_baseline": False,
        })

    scored.sort(key=lambda x: x["avg_engagement_rate"], reverse=True)
    return scored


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
            .select("likes, comments, shares, views, posted_at, competitor_name")
            .eq("platform", norm_plat)
            .or_(content_type_predicate(c_type))
            .execute()
        )
        comp_data = drop_excluded(comp_res.data or [], excluded_social_names(db))
        comp_rows = [
            {
                "likes": r.get("likes"),
                "comments": r.get("comments"),
                "shares": r.get("shares"),
                "views": r.get("views"),
                "ts": r.get("posted_at"),
            }
            for r in comp_data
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
                f"{_format_bucket_sri_lanka(target_weekday, target_hour)}; found {sample_size}."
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
            .select("likes, comments, shares, views, posted_at, competitor_name")
            .eq("platform", norm_plat)
            .or_(content_type_predicate(c_type))
            .execute()
        )
        comp_data = drop_excluded(comp_res.data or [], excluded_social_names(db))

        all_rows = (own_res.data or []) + comp_data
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

        raw_buckets = [
            {
                "weekday": wday,
                "hour": hr,
                "bucket": f"{wday} {hr:02d}:00-{(hr + 1) % 24:02d}:00",
                "rates": rates,
            }
            for (wday, hr), rates in bucket_rates.items()
        ]
        return score_timing_buckets(raw_buckets, MIN_TIMING_SAMPLE)[:top_n]
    except Exception:
        return []
