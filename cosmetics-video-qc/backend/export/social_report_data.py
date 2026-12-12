"""Monthly Social Report: every number in the report is computed here, from real rows.

Nothing in this module estimates, samples or fills a gap. A value that is not in the
database is ``None`` and the PDF prints "Not available". Gemini only ever receives the
output of :func:`build_report_data` and writes words about it.

Scope: our own accounts only (``competitors.is_own = true``), four platforms.
"""

from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone
from statistics import median
from typing import Any

logger = logging.getLogger("export.social_report_data")

PLATFORMS = ("facebook", "instagram", "youtube", "tiktok")
PLATFORM_LABELS = {
    "facebook": "Facebook",
    "instagram": "Instagram",
    "youtube": "YouTube",
    "tiktok": "TikTok",
}
AUDIENCE_WORD = {
    "facebook": "followers",
    "instagram": "followers",
    "tiktok": "followers",
    "youtube": "subscribers",
}

SRI_LANKA_TZ = timezone(timedelta(hours=5, minutes=30))
NON_VIDEO = {"photo", "carousel", "post"}
FORMAT_LABELS = {
    "reel": "Reel",
    "video": "Video",
    "carousel": "Carousel",
    "photo": "Photo",
    "post": "Post",
}

# Post score weights. Shown to the reader in "How the top posts are ranked".
SCORE_WEIGHTS = {"reach": 0.40, "interaction_rate": 0.30, "shares": 0.15, "saves": 0.15}
TOP_N = 10
UNDERPERFORMER_N = 3
MIN_POSTS_FOR_UNDERPERFORMERS = 8
MIN_POSTS_FOR_PATTERNS = 8
MIN_POSTS_PER_BUCKET = 2

DAY_PARTS = (
    ("Morning (05:00-11:59)", 5, 12),
    ("Afternoon (12:00-16:59)", 12, 17),
    ("Evening (17:00-21:59)", 17, 22),
    ("Night (22:00-04:59)", 22, 29),  # 22..28 wraps via (hour + 24) below
)
WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


# --------------------------------------------------------------------------- #
# small helpers                                                               #
# --------------------------------------------------------------------------- #


def valid_month(month: Any) -> bool:
    text = str(month or "")
    if len(text) != 7 or text[4] != "-":
        return False
    try:
        year, index = int(text[:4]), int(text[5:])
    except ValueError:
        return False
    return 2000 <= year <= 2200 and 1 <= index <= 12


def previous_month(month: str) -> str:
    year, index = int(month[:4]), int(month[5:])
    return f"{year - 1}-12" if index == 1 else f"{year}-{index - 1:02d}"


def next_month(month: str) -> str:
    year, index = int(month[:4]), int(month[5:])
    return f"{year + 1}-01" if index == 12 else f"{year}-{index + 1:02d}"


def month_label(month: str) -> str:
    names = ("January", "February", "March", "April", "May", "June", "July",
             "August", "September", "October", "November", "December")
    return f"{names[int(month[5:]) - 1]} {month[:4]}"


def month_bounds_utc(month: str) -> tuple[datetime, datetime]:
    """[start, end) of a month in Sri Lanka time, as UTC datetimes."""
    start_local = datetime(int(month[:4]), int(month[5:]), 1, tzinfo=SRI_LANKA_TZ)
    nxt = next_month(month)
    end_local = datetime(int(nxt[:4]), int(nxt[5:]), 1, tzinfo=SRI_LANKA_TZ)
    return start_local.astimezone(timezone.utc), end_local.astimezone(timezone.utc)


def days_in_month(month: str) -> int:
    start, end = month_bounds_utc(month)
    return round((end - start).total_seconds() / 86400)


def parse_ts(value: Any) -> datetime | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        dt = value
    else:
        text = str(value).strip().replace("Z", "+00:00")
        try:
            dt = datetime.fromisoformat(text)
        except ValueError:
            try:
                dt = datetime.combine(date.fromisoformat(text[:10]), datetime.min.time())
            except ValueError:
                return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def local_dt(value: Any) -> datetime | None:
    dt = parse_ts(value)
    return dt.astimezone(SRI_LANKA_TZ) if dt else None


def known_count(value: Any) -> float | None:
    """A non-negative finite number, else None. Booleans and blanks are unknown."""
    if value is None or value == "" or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if number != number or number in (float("inf"), float("-inf")) or number < 0:
        return None
    return number


def as_int(value: float | None) -> int | None:
    return None if value is None else int(round(value))


def fmt_media(media_type: Any) -> str:
    key = str(media_type or "").strip().lower()
    return key if key in FORMAT_LABELS else ("post" if not key else key)


def is_non_video(media_type: Any) -> bool:
    return fmt_media(media_type) in NON_VIDEO


def pct_change(current: float | None, previous: float | None) -> float | None:
    if current is None or previous is None or previous == 0:
        return None
    return (current - previous) / previous * 100.0


# --------------------------------------------------------------------------- #
# followers                                                                   #
# --------------------------------------------------------------------------- #


def follower_stats(snapshots: list[dict], month: str) -> dict | None:
    """Start, end, gain and daily series for one account's snapshots, or None.

    ``start`` is the last reading BEFORE the month (basis ``previous_reading``). When no
    earlier reading exists, the first reading inside the month is used and the basis says so.
    """
    start_utc, end_utc = month_bounds_utc(month)
    readings: list[tuple[datetime, float]] = []
    for row in snapshots:
        stamp = parse_ts(row.get("captured_at"))
        value = known_count(row.get("followers"))
        if stamp is None or value is None:
            continue
        readings.append((stamp, value))
    readings.sort(key=lambda item: item[0])
    inside = [item for item in readings if start_utc <= item[0] < end_utc]
    before = [item for item in readings if item[0] < start_utc]
    if not inside:
        return None

    if before:
        start_reading, basis = before[-1], "previous_reading"
    else:
        start_reading, basis = inside[0], "first_reading_in_month"
    end_reading = inside[-1]
    if start_reading[0] == end_reading[0]:
        # A single reading is not a change. Say nothing rather than report a made-up 0.
        return None

    # One point per Sri Lanka day: the last reading of that day.
    by_day: dict[str, tuple[datetime, float]] = {}
    for stamp, value in inside:
        day = stamp.astimezone(SRI_LANKA_TZ).date().isoformat()
        by_day[day] = (stamp, value)
    series = [(day, by_day[day][1]) for day in sorted(by_day)]

    biggest_jump = None
    biggest_drop = None
    prev_day, prev_val = (None, None)
    if basis == "previous_reading":
        prev_day = start_reading[0].astimezone(SRI_LANKA_TZ).date().isoformat()
        prev_val = start_reading[1]
    for day, value in series:
        if prev_val is not None:
            delta = value - prev_val
            span = (date.fromisoformat(day) - date.fromisoformat(prev_day)).days
            if span == 1:  # only a one-day step is a "day"; longer gaps are not attributed
                if delta > 0 and (biggest_jump is None or delta > biggest_jump["change"]):
                    biggest_jump = {"day": day, "change": int(delta)}
                if delta < 0 and (biggest_drop is None or delta < biggest_drop["change"]):
                    biggest_drop = {"day": day, "change": int(delta)}
        prev_day, prev_val = day, value

    gain = end_reading[1] - start_reading[1]
    return {
        "start": int(start_reading[1]),
        "start_at": start_reading[0].astimezone(SRI_LANKA_TZ).date().isoformat(),
        "start_basis": basis,
        "end": int(end_reading[1]),
        "end_at": end_reading[0].astimezone(SRI_LANKA_TZ).date().isoformat(),
        "gain": int(gain),
        "gain_pct": (gain / start_reading[1] * 100.0) if start_reading[1] else None,
        "readings": len(inside),
        "series": [(day, int(value)) for day, value in series],
        "biggest_single_day_gain": biggest_jump,
        "biggest_single_day_drop": biggest_drop,
    }


# --------------------------------------------------------------------------- #
# posts                                                                       #
# --------------------------------------------------------------------------- #


def post_time(post: dict) -> datetime | None:
    return parse_ts(post.get("posted_at")) or parse_ts(post.get("post_date"))


def post_in_month(post: dict, month: str) -> bool:
    stamp = post_time(post)
    if stamp is None:
        return False
    start, end = month_bounds_utc(month)
    return start <= stamp < end


def post_metrics(post: dict) -> dict:
    """Known values for one post. ``None`` is unknown; a platform zero is also unknown
    for views/saves/shares (the scrapers store 0 when a platform does not report it)."""
    media = fmt_media(post.get("media_type"))
    views = known_count(post.get("views"))
    likes = known_count(post.get("likes"))
    comments = known_count(post.get("comments"))
    shares = known_count(post.get("shares"))
    saves = known_count(post.get("saves"))
    if views == 0:
        views = None
    interactions_known = [v for v in (likes, comments, shares) if v is not None]
    interactions = sum(interactions_known) if interactions_known else None
    non_video = media in NON_VIDEO
    if non_video:
        reach_parts = [v for v in (likes, comments) if v is not None]
        reach = sum(reach_parts) if reach_parts else None
        rate = None
    else:
        reach = views
        rate = (interactions / views) if (views and interactions is not None) else None
    return {
        "media": media,
        "non_video": non_video,
        "views": views,
        "likes": likes,
        "comments": comments,
        "shares": shares,
        "saves": saves,
        "interactions": interactions,
        "reach": reach,
        "rate": rate,
    }


def _percentile(value: float, population: list[float]) -> float:
    below = sum(1 for item in population if item < value)
    equal = sum(1 for item in population if item == value)
    return (below + 0.5 * equal) / len(population)


def score_posts(posts: list[dict]) -> list[dict]:
    """Attach ``score`` (0-100) to each post dict, normalised inside platform AND format.

    A reel is compared with reels, a carousel with carousels, so a platform that reports
    views and one that does not stay comparable. A metric counts for a group only when at
    least one post in the group reports it above zero; the weights of the metrics that do
    exist are re-scaled so a post is never penalised for something the platform hides.
    """
    groups: dict[tuple[str, bool], list[dict]] = {}
    for post in posts:
        groups.setdefault((post["platform"], post["m"]["non_video"]), []).append(post)

    for group in groups.values():
        populations: dict[str, list[float]] = {}
        for key, getter in (
            ("reach", lambda m: m["reach"]),
            ("interaction_rate", lambda m: m["rate"]),
            ("shares", lambda m: m["shares"]),
            ("saves", lambda m: m["saves"]),
        ):
            values = [getter(p["m"]) for p in group]
            values = [v for v in values if v is not None]
            if values and max(values) > 0:
                populations[key] = values
        for post in group:
            weight_sum = 0.0
            total = 0.0
            used: list[str] = []
            for key, population in populations.items():
                getter = {
                    "reach": post["m"]["reach"],
                    "interaction_rate": post["m"]["rate"],
                    "shares": post["m"]["shares"],
                    "saves": post["m"]["saves"],
                }[key]
                if getter is None:
                    continue
                weight = SCORE_WEIGHTS[key]
                total += weight * _percentile(getter, population)
                weight_sum += weight
                used.append(key)
            if weight_sum > 0:
                post["score"] = round(total / weight_sum * 100.0, 1)
                post["score_inputs"] = used
            else:
                post["score"] = None
                post["score_inputs"] = []
    return posts


def _post_view(post: dict) -> dict:
    m = post["m"]
    stamp = local_dt(post["raw"].get("posted_at") or post["raw"].get("post_date"))
    return {
        "id": post["raw"].get("id"),
        "platform": post["platform"],
        "account": post["raw"].get("competitor_name"),
        "url": post["raw"].get("post_url"),
        "caption": (post["raw"].get("caption") or "").strip() or None,
        "hashtags": post["raw"].get("hashtags") if isinstance(post["raw"].get("hashtags"), list) else [],
        "format": m["media"],
        "format_label": FORMAT_LABELS.get(m["media"], m["media"].title()),
        "posted_on": stamp.date().isoformat() if stamp else None,
        "posted_weekday": WEEKDAYS[stamp.weekday()] if stamp else None,
        "views": as_int(m["views"]),
        "likes": as_int(m["likes"]),
        "comments": as_int(m["comments"]),
        "shares": as_int(m["shares"]),
        "saves": as_int(m["saves"]),
        "interactions": as_int(m["interactions"]),
        "interaction_rate": m["rate"],
        "score": post.get("score"),
        "score_inputs": post.get("score_inputs") or [],
        "thumbnail_url": post["raw"].get("preview_cache_url") or post["raw"].get("thumbnail_url"),
        "thumbnail_key": post["raw"].get("preview_cache_key"),
    }


def _sum_known(values: list[float | None]) -> int | None:
    known = [v for v in values if v is not None]
    return int(sum(known)) if known else None


def platform_post_stats(posts: list[dict]) -> dict:
    """Totals and per-format breakdown for one platform's posts (already scored)."""
    views_known = [p["m"]["views"] for p in posts if p["m"]["views"] is not None]
    # Interaction rate: numerator and denominator cover the same posts only.
    paired = [p["m"] for p in posts if p["m"]["views"] and p["m"]["interactions"] is not None]
    rate = (sum(m["interactions"] for m in paired) / sum(m["views"] for m in paired)) if paired else None

    formats: dict[str, dict] = {}
    for post in posts:
        formats.setdefault(post["m"]["media"], []).append(post)
    format_rows = []
    for media, items in formats.items():
        scores = [p["score"] for p in items if p.get("score") is not None]
        reach = [p["m"]["reach"] for p in items if p["m"]["reach"] is not None]
        format_rows.append({
            "format": media,
            "format_label": FORMAT_LABELS.get(media, media.title()),
            "posts": len(items),
            "median_reach": as_int(median(reach)) if reach else None,
            "reach_is_views": not items[0]["m"]["non_video"],
            "avg_score": round(sum(scores) / len(scores), 1) if scores else None,
        })
    format_rows.sort(key=lambda r: (-r["posts"], r["format"]))
    return {
        "posts": len(posts),
        "total_views": _sum_known([p["m"]["views"] for p in posts]) if views_known else None,
        "posts_with_views": len(views_known),
        "total_likes": _sum_known([p["m"]["likes"] for p in posts]),
        "total_comments": _sum_known([p["m"]["comments"] for p in posts]),
        "total_shares": _sum_known([p["m"]["shares"] for p in posts]),
        "total_saves": _sum_known([p["m"]["saves"] for p in posts if (p["m"]["saves"] or 0) > 0]),
        "total_interactions": _sum_known([p["m"]["interactions"] for p in posts]),
        "interaction_rate": rate,
        "formats": format_rows,
    }


# --------------------------------------------------------------------------- #
# assembly                                                                    #
# --------------------------------------------------------------------------- #


def _accounts_by_platform(competitors: list[dict]) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {p: [] for p in PLATFORMS}
    for row in competitors:
        if not row.get("is_own"):
            continue
        platform = str(row.get("platform") or "").lower()
        if platform in out:
            out[platform].append(row)
    return out


def _combine_followers(per_account: list[dict | None]) -> dict | None:
    """Sum accounts of one platform. Only when EVERY account has a reading; else None."""
    if not per_account or any(item is None for item in per_account):
        return None
    if len(per_account) == 1:
        return per_account[0]
    by_day: dict[str, int] = {}
    for item in per_account:
        for day, value in item["series"]:
            by_day[day] = by_day.get(day, 0) + value
    first = per_account[0]
    start = sum(i["start"] for i in per_account)
    end = sum(i["end"] for i in per_account)
    return {
        **first,
        "start": start,
        "end": end,
        "gain": end - start,
        "gain_pct": ((end - start) / start * 100.0) if start else None,
        "readings": min(i["readings"] for i in per_account),
        "series": sorted(by_day.items()),
        "biggest_single_day_gain": None,
        "biggest_single_day_drop": None,
    }


def build_report_data(
    *,
    month: str,
    competitors: list[dict],
    snapshots: list[dict],
    posts: list[dict],
    targets: list[dict] | None = None,
    manual_metrics: list[dict] | None = None,
    generated_at: datetime | None = None,
) -> dict:
    """Pure function: raw rows in, report facts out. No I/O."""
    if not valid_month(month):
        raise ValueError(f"month must look like 2026-11, got {month!r}")
    prev = previous_month(month)
    accounts = _accounts_by_platform(competitors)
    snaps_by_comp: dict[str, list[dict]] = {}
    for row in snapshots:
        snaps_by_comp.setdefault(str(row.get("competitor_id")), []).append(row)

    # Own posts per platform, matched on the account name like the Social KPI tab does.
    own_names = {
        p: {str(a.get("name") or "").lower() for a in accounts[p]} for p in PLATFORMS
    }
    all_scored: list[dict] = []
    cur_by_platform: dict[str, list[dict]] = {p: [] for p in PLATFORMS}
    prev_by_platform: dict[str, list[dict]] = {p: [] for p in PLATFORMS}
    for raw in posts:
        platform = str(raw.get("platform") or "").lower()
        if platform not in PLATFORMS:
            continue
        if str(raw.get("competitor_name") or "").lower() not in own_names[platform]:
            continue
        entry = {"raw": raw, "platform": platform, "m": post_metrics(raw)}
        if post_in_month(raw, month):
            cur_by_platform[platform].append(entry)
        elif post_in_month(raw, prev):
            prev_by_platform[platform].append(entry)
    for platform in PLATFORMS:
        score_posts(cur_by_platform[platform])
        all_scored.extend(cur_by_platform[platform])

    platform_blocks: dict[str, dict] = {}
    for platform in PLATFORMS:
        accts = accounts[platform]
        cur_posts = cur_by_platform[platform]
        prev_posts = prev_by_platform[platform]
        if not accts and not cur_posts:
            platform_blocks[platform] = {
                "platform": platform,
                "label": PLATFORM_LABELS[platform],
                "audience_word": AUDIENCE_WORD[platform],
                "tracked": False,
            }
            continue
        cur_followers = _combine_followers([
            follower_stats(snaps_by_comp.get(str(a.get("id")), []), month) for a in accts
        ])
        prev_followers = _combine_followers([
            follower_stats(snaps_by_comp.get(str(a.get("id")), []), prev) for a in accts
        ])
        stats = platform_post_stats(cur_posts)
        prev_stats = platform_post_stats(prev_posts)

        ranked = sorted(
            [p for p in cur_posts if p.get("score") is not None],
            key=lambda p: (-p["score"], -(p["m"]["reach"] or 0), str(p["raw"].get("id"))),
        )
        unranked = len(cur_posts) - len(ranked)
        top = [_post_view(p) for p in ranked[:TOP_N]]
        for index, view in enumerate(top, start=1):
            view["rank"] = index
        top_ids = {v["id"] for v in top}
        bottom: list[dict] = []
        if len(ranked) >= MIN_POSTS_FOR_UNDERPERFORMERS:
            for p in reversed(ranked):
                view = _post_view(p)
                if view["id"] in top_ids:
                    continue
                bottom.append(view)
                if len(bottom) == UNDERPERFORMER_N:
                    break

        platform_blocks[platform] = {
            "platform": platform,
            "label": PLATFORM_LABELS[platform],
            "audience_word": AUDIENCE_WORD[platform],
            "tracked": True,
            "accounts": sorted({str(a.get("name") or "") for a in accts if a.get("name")}),
            "followers": cur_followers,
            "previous_followers": (
                {"gain": prev_followers["gain"], "gain_pct": prev_followers["gain_pct"]}
                if prev_followers else None
            ),
            "gain_change_vs_previous": (
                cur_followers["gain"] - prev_followers["gain"]
                if (prev_followers and cur_followers) else None
            ),
            "stats": stats,
            "previous_stats": {
                "posts": prev_stats["posts"],
                "total_views": prev_stats["total_views"],
                "total_interactions": prev_stats["total_interactions"],
            },
            "posts_change_pct": pct_change(stats["posts"], prev_stats["posts"]) if prev_stats["posts"] else None,
            "views_change_pct": pct_change(stats["total_views"], prev_stats["total_views"]),
            "interactions_change_pct": pct_change(
                stats["total_interactions"], prev_stats["total_interactions"]
            ),
            "top_posts": top,
            "ranked_posts": len(ranked),
            "unranked_posts": unranked,
            "underperformers": bottom,
        }

    patterns = _posting_patterns(all_scored)
    cross = _cross_platform(platform_blocks)
    target_rows = _targets(month, targets or [], platform_blocks)
    imported = _imported(month, manual_metrics or [])

    generated = generated_at or datetime.now(timezone.utc)
    return {
        "month": month,
        "month_label": month_label(month),
        "previous_month": prev,
        "previous_month_label": month_label(prev),
        "days_in_month": days_in_month(month),
        "generated_at": generated.astimezone(SRI_LANKA_TZ).strftime("%Y-%m-%d %H:%M"),
        "platforms": platform_blocks,
        "cross_platform": cross,
        "patterns": patterns,
        "format_comparison": _format_comparison(all_scored),
        "targets": target_rows,
        "imported_metrics": imported,
        "score_weights": SCORE_WEIGHTS,
        "total_posts": len(all_scored),
    }


def _posting_patterns(scored: list[dict]) -> dict:
    items = [p for p in scored if p.get("score") is not None and post_time(p["raw"])]
    if len(items) < MIN_POSTS_FOR_PATTERNS:
        return {"available": False, "posts_used": len(items), "minimum": MIN_POSTS_FOR_PATTERNS}
    weekdays: dict[int, list[float]] = {}
    parts: dict[str, list[float]] = {}
    for p in items:
        stamp = local_dt(p["raw"].get("posted_at") or p["raw"].get("post_date"))
        if stamp is None:
            continue
        weekdays.setdefault(stamp.weekday(), []).append(p["score"])
        hour = stamp.hour
        for label, lo, hi in DAY_PARTS:
            h = hour if hour >= 5 else hour + 24
            if lo <= h < hi:
                parts.setdefault(label, []).append(p["score"])
                break
    # The post's own timestamp can be date-only (midnight); then the hour is meaningless.
    hour_known = any(
        (parse_ts(p["raw"].get("posted_at")) is not None
         and local_dt(p["raw"].get("posted_at")).time() != datetime.min.time())
        for p in items
    )

    def rows(mapping: dict, labeller) -> list[dict]:
        out = []
        for key, scores in mapping.items():
            out.append({
                "label": labeller(key),
                "posts": len(scores),
                "avg_score": round(sum(scores) / len(scores), 1),
                "enough": len(scores) >= MIN_POSTS_PER_BUCKET,
            })
        return out

    weekday_rows = sorted(rows(weekdays, lambda k: WEEKDAYS[k]), key=lambda r: WEEKDAYS.index(r["label"]))
    part_rows = rows(parts, lambda k: k) if hour_known else []
    part_rows.sort(key=lambda r: [d[0] for d in DAY_PARTS].index(r["label"]))
    best_weekday = max((r for r in weekday_rows if r["enough"]), key=lambda r: r["avg_score"], default=None)
    best_part = max((r for r in part_rows if r["enough"]), key=lambda r: r["avg_score"], default=None)
    return {
        "available": True,
        "posts_used": len(items),
        "weekdays": weekday_rows,
        "day_parts": part_rows,
        "best_weekday": best_weekday,
        "best_day_part": best_part,
        "minimum_per_bucket": MIN_POSTS_PER_BUCKET,
    }


def _format_comparison(scored: list[dict]) -> dict:
    by_format: dict[str, list[float]] = {}
    for p in scored:
        if p.get("score") is not None:
            by_format.setdefault(p["m"]["media"], []).append(p["score"])
    rows = [{
        "format": key,
        "format_label": FORMAT_LABELS.get(key, key.title()),
        "posts": len(values),
        "avg_score": round(sum(values) / len(values), 1),
        "enough": len(values) >= MIN_POSTS_PER_BUCKET,
    } for key, values in by_format.items()]
    rows.sort(key=lambda r: (-r["avg_score"], r["format"]))
    return {"rows": rows, "available": len(rows) >= 2}


def _cross_platform(blocks: dict[str, dict]) -> dict:
    rows = []
    total_gain = 0
    gains_known = 0
    for platform in PLATFORMS:
        block = blocks[platform]
        if not block.get("tracked"):
            continue
        f = block.get("followers")
        rows.append({
            "platform": platform,
            "label": block["label"],
            "audience_word": block["audience_word"],
            "audience": f["end"] if f else None,
            "gain": f["gain"] if f else None,
            "gain_pct": f["gain_pct"] if f else None,
            "posts": block["stats"]["posts"],
            "interactions": block["stats"]["total_interactions"],
            "views": block["stats"]["total_views"],
        })
        if f:
            gains_known += 1
            total_gain += f["gain"]
    gain_rows = [r for r in rows if r["gain"] is not None]
    best = max(gain_rows, key=lambda r: r["gain"], default=None)
    return {
        "rows": rows,
        "total_gain": total_gain if gains_known else None,
        "platforms_with_gain_data": gains_known,
        "best_gain_platform": best["platform"] if best and best["gain"] > 0 else None,
    }


def _targets(month: str, targets: list[dict], blocks: dict[str, dict]) -> list[dict]:
    out = []
    for row in targets:
        platform = str(row.get("platform") or "").lower()
        target = known_count(row.get("target"))
        if platform not in blocks or target is None or not blocks[platform].get("tracked"):
            continue
        f = blocks[platform].get("followers")
        actual = f["end"] if f else None
        out.append({
            "platform": platform,
            "label": PLATFORM_LABELS[platform],
            "metric": AUDIENCE_WORD[platform],
            "account": row.get("account"),
            "target": int(target),
            "actual": actual,
            "pct_of_target": (actual / target * 100.0) if (actual is not None and target) else None,
        })
    return out


def _imported(month: str, rows: list[dict]) -> list[dict]:
    """Imported (CSV) private metrics for the month, passed through untouched."""
    out = []
    for row in rows:
        period = str(row.get("period_start") or "")[:7]
        platform = str(row.get("platform") or "").lower()
        value = known_count(row.get("value"))
        if period != month or platform not in PLATFORMS or value is None:
            continue
        out.append({
            "platform": platform,
            "label": PLATFORM_LABELS[platform],
            "account": row.get("account"),
            "metric": row.get("metric"),
            "value": value,
        })
    out.sort(key=lambda r: (PLATFORMS.index(r["platform"]), str(r["metric"])))
    return out


# --------------------------------------------------------------------------- #
# database loader                                                             #
# --------------------------------------------------------------------------- #


def _paged(query_factory, page_size: int = 1000, max_rows: int = 50000) -> list[dict]:
    rows: list[dict] = []
    offset = 0
    while offset < max_rows:
        chunk = query_factory().range(offset, offset + page_size - 1).execute().data or []
        rows.extend(chunk)
        if len(chunk) < page_size:
            break
        offset += page_size
    return rows


def load_report_inputs(db, month: str) -> dict:
    """Read only the rows the report needs. Optional tables may be missing."""
    start_utc, end_utc = month_bounds_utc(month)
    prev_start, _ = month_bounds_utc(previous_month(month))
    # Back far enough to find the last reading before the PREVIOUS month too.
    snap_floor = (prev_start - timedelta(days=45)).isoformat()

    competitors = (
        db.table("competitors").select("id,name,platform,is_own,is_active")
        .eq("is_own", True).execute().data or []
    )
    ids = [c["id"] for c in competitors]
    names = sorted({c["name"] for c in competitors if c.get("name")})
    snapshots: list[dict] = []
    posts: list[dict] = []
    if ids:
        snapshots = _paged(lambda: (
            db.table("competitor_profile_snapshots")
            .select("competitor_id,platform,captured_at,followers")
            .in_("competitor_id", ids)
            .gte("captured_at", snap_floor).lt("captured_at", end_utc.isoformat())
            .order("captured_at").order("id")
        ))
    if names:
        posts = _paged(lambda: (
            db.table("competitor_posts")
            .select("id,competitor_name,platform,post_url,caption,hashtags,posted_at,post_date,"
                    "media_type,views,likes,comments,shares,saves,thumbnail_url,preview_cache_url,preview_cache_key")
            .in_("competitor_name", names)
            .gte("posted_at", prev_start.isoformat()).lt("posted_at", end_utc.isoformat())
            .order("posted_at").order("id")
        ))
    targets: list[dict] = []
    manual: list[dict] = []
    try:
        targets = (
            db.table("kpi_targets").select("account,platform,metric,month,target")
            .eq("month", f"{month}-01").execute().data or []
        )
    except Exception:  # noqa: BLE001 - optional table
        logger.info("kpi_targets unavailable; report has no targets section", exc_info=True)
    try:
        manual = (
            db.table("kpi_manual_metrics")
            .select("platform,account,metric,period_start,value")
            .eq("period_start", f"{month}-01").in_("account", names or [""]).execute().data or []
        )
    except Exception:  # noqa: BLE001 - optional table
        logger.info("kpi_manual_metrics unavailable; report has no imported section", exc_info=True)
    return {
        "competitors": competitors,
        "snapshots": snapshots,
        "posts": posts,
        "targets": targets,
        "manual_metrics": manual,
    }


def build_report_data_from_db(db, month: str) -> dict:
    return build_report_data(month=month, **load_report_inputs(db, month))
