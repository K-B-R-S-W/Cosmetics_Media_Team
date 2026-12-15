"""competitors/progress.py — progress facts and ranking from our own snapshots.

Pure code, no LLM (P4.1 A2). It compares the LATEST capture with the PREVIOUS one and
with the FIRST one, and never invents a number: a value that is missing in either side
of a comparison stays NULL.

Everything the report and the verdict use comes from here:

* followers per platform: latest / previous / first plus absolute and percent change;
* ads: active count, ads kept in the latest capture, new ads, ads that rotated out of
  the latest three, ads that stopped (isActive false or end date passed), days running,
  the longest-running active ad, the platforms used and the variant count;
* numeric metric deltas for any metric present in both snapshots (so likes-style growth
  works the moment an actor returns it);
* history state: with a single capture it is "baseline" and no progress is claimed;
* a stable ``facts_hash`` used to cache verdicts.

Ranking is separate and per metric: a competitor with no data on a metric is excluded
from that metric (never ranked last).
"""

from __future__ import annotations

import hashlib
import json
from datetime import date, datetime, timezone

PLATFORMS = ("instagram", "tiktok", "facebook")
BASELINE_STATE = "baseline"
COMPARISON_STATE = "comparison"
BASELINE_MESSAGE = "Baseline recorded, comparison available after the next check"
# Ranking metrics, in report order. A metric whose value is NULL is not ranked.
RANK_METRICS = ("followers_growth_pct", "active_ads", "new_ads", "avg_days_running_active")


def _as_number(value):
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        return value
    text = str(value).strip().replace(",", "")
    try:
        return float(text)
    except ValueError:
        return None


def _delta(latest, previous) -> dict | None:
    """Absolute and percent change; None when either side is missing (never 0)."""
    latest_num = _as_number(latest)
    previous_num = _as_number(previous)
    if latest_num is None or previous_num is None:
        return None
    absolute = latest_num - previous_num
    percent = None
    if previous_num:
        percent = round((absolute / previous_num) * 100.0, 2)
    return {"absolute": round(absolute, 2), "percent": percent}


def _parse_date(value) -> date | None:
    text = str(value or "").strip()[:10]
    if not text:
        return None
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def _today(now: datetime | None = None) -> date:
    return (now or datetime.now(timezone.utc)).date()


def days_running(start_date, end_date=None, *, now: datetime | None = None) -> int | None:
    """Whole days from the start date to the end date (or today). None without a start."""
    start = _parse_date(start_date)
    if start is None:
        return None
    end = _parse_date(end_date) or _today(now)
    return max(0, (end - start).days)


def group_captures(profile_snapshots: list[dict]) -> list[dict]:
    """Distinct captures, oldest first, with the platforms each one covered."""
    by_id: dict[str, dict] = {}
    for snapshot in profile_snapshots:
        capture_id = str(snapshot.get("capture_id") or "")
        if not capture_id:
            continue
        entry = by_id.setdefault(capture_id, {
            "capture_id": capture_id,
            "captured_at": snapshot.get("captured_at"),
            "platforms": set(),
        })
        if snapshot.get("captured_at") and (entry["captured_at"] is None
                                            or str(snapshot["captured_at"]) < str(entry["captured_at"])):
            entry["captured_at"] = snapshot["captured_at"]
        if snapshot.get("platform"):
            entry["platforms"].add(str(snapshot["platform"]).lower())
    ordered = sorted(by_id.values(), key=lambda item: str(item["captured_at"] or ""))
    for entry in ordered:
        entry["platforms"] = sorted(entry["platforms"])
    return ordered


def _followers_facts(profile_snapshots: list[dict], captures: list[dict]) -> dict:
    """Per platform: latest/previous/first plus deltas. NULL-safe."""
    latest_id = captures[-1]["capture_id"] if captures else None
    previous_id = captures[-2]["capture_id"] if len(captures) > 1 else None
    first_id = captures[0]["capture_id"] if captures else None
    result: dict = {}
    for platform in PLATFORMS:
        rows = [
            snapshot for snapshot in profile_snapshots
            if str(snapshot.get("platform") or "").lower() == platform
        ]
        if not rows:
            continue
        by_capture = {str(row.get("capture_id")): row for row in rows}
        latest = (by_capture.get(latest_id) or {}).get("followers")
        previous = (by_capture.get(previous_id) or {}).get("followers") if previous_id else None
        first = (by_capture.get(first_id) or {}).get("followers") if first_id else None
        latest_likes = (by_capture.get(latest_id) or {}).get("likes_total")
        previous_likes = (by_capture.get(previous_id) or {}).get("likes_total") if previous_id else None
        result[platform] = {
            "latest": latest,
            "previous": previous,
            "first": first,
            "change_previous": _delta(latest, previous) if previous_id else None,
            "change_first": _delta(latest, first) if first_id and first_id != latest_id else None,
            "posts_count": (by_capture.get(latest_id) or {}).get("posts_count"),
            "likes_total": latest_likes,
            # P4.1 A2 follow-up: page likes come from the Meta ad payload, so Facebook
            # still shows growth when the payload has no follower count at all.
            "likes_change_previous": _delta(latest_likes, previous_likes) if previous_id else None,
            "likes_history": [
                {
                    "capture_id": capture["capture_id"],
                    "captured_at": capture["captured_at"],
                    "likes_total": (by_capture.get(capture["capture_id"]) or {}).get("likes_total"),
                }
                for capture in captures
            ],
            "history": [
                {
                    "capture_id": capture["capture_id"],
                    "captured_at": capture["captured_at"],
                    "followers": (by_capture.get(capture["capture_id"]) or {}).get("followers"),
                }
                for capture in captures
            ],
        }
    return result


def _ad_snapshots_by_capture(ad_snapshots: list[dict], ads_by_id: dict) -> dict:
    grouped: dict[str, list[dict]] = {}
    for snapshot in ad_snapshots:
        ad = ads_by_id.get(str(snapshot.get("ad_id")))
        if not ad:
            continue
        merged = {**ad, **{key: value for key, value in snapshot.items() if value is not None}}
        merged["ad_id"] = str(snapshot.get("ad_id"))
        grouped.setdefault(str(snapshot.get("capture_id")), []).append(merged)
    return grouped



def _kept_limit(rows: list[dict]) -> int | None:
    """The ads-per-competitor limit a capture recorded on its own snapshot rows."""
    values = []
    for row in rows:
        value = row.get("ads_per_competitor")
        if isinstance(value, bool) or value is None:
            continue
        try:
            values.append(int(value))
        except (TypeError, ValueError):
            continue
    return max(values) if values else None


def cap_previous_kept(previous: list[dict], current: list[dict]) -> list[dict]:
    """The previous capture's kept set, capped to min(previous N, current N).

    N is chosen at click time, so a check that keeps 2 ads after a check that kept 3
    must not label the 3rd previous ad "rotated out" - it was simply never in scope
    this time. The cap keeps the newest ads by start date, the same order the capture
    itself used, so the comparison is like for like.
    """
    if not previous:
        return []
    previous_limit = _kept_limit(previous) or len(previous)
    current_limit = _kept_limit(current)
    effective = previous_limit if current_limit is None else min(previous_limit, current_limit)
    if effective >= len(previous):
        return list(previous)
    ordered = sorted(previous, key=_ad_sort_key, reverse=True)
    return ordered[:max(0, effective)]


def _ad_sort_key(row: dict) -> tuple:
    """Newest-first ordering of a stored ad row (undated ads last)."""
    return (
        _parse_date(row.get("start_date")) or date.min,
        str(row.get("ad_archive_id") or row.get("ad_id") or ""),
    )


def _ads_facts(ad_snapshots: list[dict], ads_by_id: dict, captures: list[dict],
               *, now: datetime | None = None) -> dict:
    """Ads in the latest capture versus the previous one, plus running time."""
    grouped = _ad_snapshots_by_capture(ad_snapshots, ads_by_id)
    latest_id = captures[-1]["capture_id"] if captures else None
    previous_id = captures[-2]["capture_id"] if len(captures) > 1 else None
    latest = grouped.get(latest_id, []) if latest_id else []
    previous = grouped.get(previous_id, []) if previous_id else []
    latest_ids = {row["ad_id"] for row in latest}
    previous_ids = {row["ad_id"] for row in previous}
    # P4.1 A2 follow-up: changing N between two checks must never invent a rotation.
    compared_previous_ids = {
        row["ad_id"] for row in cap_previous_kept(previous, latest)
    } if previous_id else set()

    detail = []
    for row in latest:
        running = days_running(row.get("start_date"), row.get("end_date"), now=now)
        detail.append({
            "ad_id": row["ad_id"],
            "ad_archive_id": row.get("ad_archive_id"),
            "start_date": row.get("start_date"),
            "end_date": row.get("end_date"),
            "days_running": running,
            "is_active": row.get("is_active"),
            "platforms": row.get("publisher_platforms") or [],
            "ad_format": row.get("ad_format"),
            "cta_text": row.get("cta_text"),
            "variants": (row.get("metrics") or {}).get("collationCount"),
            "text_excerpt": (row.get("ad_text") or "")[:220] or None,
        })
    detail.sort(key=lambda item: (item["days_running"] is None, -(item["days_running"] or 0)))

    stopped = []
    for row in latest:
        ended = _parse_date(row.get("end_date"))
        if row.get("is_active") is False or (ended is not None and ended < _today(now)):
            stopped.append(row["ad_id"])

    # An ad whose end date passed is not active any more, even if the actor still
    # reports isActive true.
    active = [item for item in detail if item["ad_id"] not in set(stopped)]
    platforms = sorted({platform for item in detail for platform in item["platforms"]})

    running_values = [item["days_running"] for item in active if item["days_running"] is not None]
    longest = None
    for item in detail:
        if item["is_active"] is not False and item["days_running"] is not None:
            longest = item
            break

    return {
        "kept": len(detail),
        "active": len(active),
        "new": sorted(latest_ids - previous_ids) if previous_id else [],
        "rotated_out": sorted(compared_previous_ids - latest_ids) if previous_id else [],
        "stopped": sorted(stopped),
        # P4.1 A2 follow-up: which limit this capture used (NULL for an older capture
        # that predates the column, so nothing is claimed about it).
        "ads_per_competitor": _kept_limit(latest),
        "previous_ads_per_competitor": _kept_limit(previous) if previous_id else None,
        "longest_running": longest,
        "platforms": platforms,
        "variants": sum(item["variants"] or 0 for item in detail if item["variants"]),
        "avg_days_running_active": (
            round(sum(running_values) / len(running_values), 1) if running_values else None
        ),
        "detail": detail,
    }



def _metric_deltas(ad_snapshots: list[dict], captures: list[dict]) -> dict:
    """Delta of every numeric metric present in both the latest and previous capture."""
    if len(captures) < 2:
        return {}
    latest_id = captures[-1]["capture_id"]
    previous_id = captures[-2]["capture_id"]
    latest = {str(row.get("ad_id")): row.get("metrics") or {} for row in ad_snapshots
              if str(row.get("capture_id")) == latest_id}
    previous = {str(row.get("ad_id")): row.get("metrics") or {} for row in ad_snapshots
                if str(row.get("capture_id")) == previous_id}
    totals: dict[str, dict] = {}
    for ad_id, metrics in latest.items():
        other = previous.get(ad_id) or {}
        for name, value in metrics.items():
            current = _as_number(value)
            before = _as_number(other.get(name))
            if current is None or before is None:
                continue
            entry = totals.setdefault(name, {"latest": 0.0, "previous": 0.0, "ads": 0})
            entry["latest"] += current
            entry["previous"] += before
            entry["ads"] += 1
    for entry in totals.values():
        entry["delta"] = round(entry["latest"] - entry["previous"], 2)
        entry["latest"] = round(entry["latest"], 2)
        entry["previous"] = round(entry["previous"], 2)
    return totals


def build_competitor_facts(
    competitor: dict,
    profile_snapshots: list[dict],
    ad_snapshots: list[dict],
    ads_by_id: dict,
    *,
    now: datetime | None = None,
) -> dict:
    """Facts for ONE competitor (all of its platform rows) from its own snapshots."""
    captures = group_captures(profile_snapshots)
    state = COMPARISON_STATE if len(captures) > 1 else BASELINE_STATE
    followers = _followers_facts(profile_snapshots, captures)
    ads = _ads_facts(ad_snapshots, ads_by_id, captures, now=now)
    return {
        "competitor_id": competitor.get("competitor_id"),
        "name": competitor.get("name"),
        "platform_rows": competitor.get("platform_rows") or [],
        "capture_count": len(captures),
        "history_state": state,
        "history_note": None if state == COMPARISON_STATE else BASELINE_MESSAGE,
        "first_capture_id": captures[0]["capture_id"] if captures else None,
        "previous_capture_id": captures[-2]["capture_id"] if len(captures) > 1 else None,
        "latest_capture_id": captures[-1]["capture_id"] if captures else None,
        "followers": followers,
        "ads": ads,
        "metric_deltas": _metric_deltas(ad_snapshots, captures),
        "followers_growth_pct": _growth_pct(followers),
        "verified_at": competitor.get("verified_at"),
        "facebook_page_id": competitor.get("facebook_page_id"),
    }


def _growth_pct(followers: dict) -> float | None:
    """The best available follower-growth percent (Instagram first)."""
    for platform in ("instagram", "tiktok", "facebook"):
        change = (followers.get(platform) or {}).get("change_previous")
        if change and change.get("percent") is not None:
            return change["percent"]
    return None


def build_facts(
    competitors: list[dict],
    profile_snapshots: list[dict],
    ad_snapshots: list[dict],
    ads_by_id: dict,
    *,
    now: datetime | None = None,
    check_run_id: str | None = None,
) -> dict:
    """The whole report input: per-competitor facts plus the overall state."""
    rows = []
    for competitor in competitors:
        row_ids = {str(row.get("id")) for row in competitor.get("platform_rows") or []}
        brand_profiles = profile_snapshots
        if row_ids:
            brand_profiles = [
                snapshot for snapshot in profile_snapshots
                if str(snapshot.get("competitor_id")) in row_ids
            ]
        brand_ads = ads_by_id
        if row_ids:
            by_name = {
                ad_id: ad for ad_id, ad in ads_by_id.items()
                if str(ad.get("competitor_name")) == str(competitor.get("name"))
            }
            if by_name:
                brand_ads = by_name
        brand_ad_snapshots = [
            snapshot for snapshot in ad_snapshots
            if str(snapshot.get("ad_id")) in brand_ads
        ]
        rows.append(
            build_competitor_facts(
                competitor, brand_profiles, brand_ad_snapshots, brand_ads, now=now
            )
        )
    states = {row["history_state"] for row in rows}
    state = COMPARISON_STATE if rows and states == {COMPARISON_STATE} else BASELINE_STATE
    captured_at = [row["captured_at"] for row in group_captures(profile_snapshots)]
    return {
        "generated_at": (now or datetime.now(timezone.utc)).isoformat(),
        "check_run_id": check_run_id,
        "history_state": state,
        "history_note": None if state == COMPARISON_STATE else BASELINE_MESSAGE,
        "capture_count": max((row["capture_count"] for row in rows), default=0),
        "first_captured_at": captured_at[0] if captured_at else None,
        "latest_captured_at": captured_at[-1] if captured_at else None,
        "competitors": rows,
        "data_limits": {
            "meta_ads_metrics": (
                "Meta returns no likes, comments, shares, views, spend, reach or impressions "
                "for Sri Lanka"
            ),
            # P5 STEP 3f: TikTok is partial, never "not covered".
            "tiktok_ads": (
                "TikTok publishes no full ad list for Sri Lanka: only competitor ads found in "
                "the Creative Center ranking or through Adyntel are included, and no spend, reach "
                "or impression figures exist for them"
            ),
        },
    }


def facts_hash(facts: dict) -> str:
    """A stable hash of the facts (no timestamps), used to cache verdicts."""
    stable = {key: value for key, value in facts.items() if key not in {"generated_at"}}
    payload = json.dumps(stable, sort_keys=True, default=str, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()



def _metric_value(competitor: dict, metric: str):
    if metric == "followers_growth_pct":
        return competitor.get("followers_growth_pct")
    if metric == "active_ads":
        return (competitor.get("ads") or {}).get("active")
    if metric == "new_ads":
        return len((competitor.get("ads") or {}).get("new") or [])
    if metric == "avg_days_running_active":
        return (competitor.get("ads") or {}).get("avg_days_running_active")
    return None


def _competition_rank(values: dict[str, float], *, higher_is_better: bool = True) -> dict[str, int]:
    """Rank the competitors that HAVE a value; ties share the same rank."""
    ordered = sorted(
        values.items(), key=lambda item: item[1], reverse=higher_is_better
    )
    ranks: dict[str, int] = {}
    previous_value = None
    previous_rank = 0
    for index, (competitor_id, value) in enumerate(ordered, start=1):
        if previous_value is not None and value == previous_value:
            ranks[competitor_id] = previous_rank
        else:
            ranks[competitor_id] = index
            previous_rank = index
        previous_value = value
    return ranks


def rank_competitors(facts: dict, previous_facts: dict | None = None) -> dict:
    """Rank on each metric separately, then average the ranks that have data.

    A competitor with no data on a metric is excluded from that metric (never ranked
    last). Movement is versus the previous report's overall rank, when there is one.
    """
    # A reference-only (non-direct) brand is never ranked and never moves anyone else's rank.
    competitors = [row for row in (facts.get("competitors") or []) if not row.get("reference_only")]
    per_metric: dict[str, dict[str, int]] = {}
    values: dict[str, dict[str, object]] = {}
    for metric in RANK_METRICS:
        metric_values = {}
        for competitor in competitors:
            value = _metric_value(competitor, metric)
            if value is None:
                continue
            metric_values[str(competitor.get("competitor_id"))] = value
        values[metric] = metric_values
        per_metric[metric] = _competition_rank(metric_values)

    rows = []
    for competitor in competitors:
        competitor_id = str(competitor.get("competitor_id"))
        ranks = {metric: per_metric[metric].get(competitor_id) for metric in RANK_METRICS}
        used = [rank for rank in ranks.values() if rank is not None]
        average = round(sum(used) / len(used), 2) if used else None
        rows.append({
            "competitor_id": competitor_id,
            "name": competitor.get("name"),
            "average_rank": average,
            "ranks": ranks,
            "values": {metric: values[metric].get(competitor_id) for metric in RANK_METRICS},
            "metrics_ranked": len(used),
        })

    ranked = sorted(
        [row for row in rows if row["average_rank"] is not None],
        key=lambda row: row["average_rank"],
    )
    position = 0
    previous_average = None
    for index, row in enumerate(ranked, start=1):
        if previous_average is not None and row["average_rank"] == previous_average:
            row["rank"] = position
        else:
            row["rank"] = index
            position = index
        previous_average = row["average_rank"]
    for row in rows:
        row.setdefault("rank", None)

    previous_ranks = {}
    if previous_facts:
        for row in (previous_facts.get("ranking") or {}).get("rows") or []:
            previous_ranks[str(row.get("competitor_id"))] = row.get("rank")
    for row in rows:
        before = previous_ranks.get(row["competitor_id"])
        row["previous_rank"] = before
        if before is None or row["rank"] is None:
            row["movement"] = None
            row["movement_label"] = "new"
        else:
            movement = before - row["rank"]
            row["movement"] = movement
            row["movement_label"] = "up" if movement > 0 else ("down" if movement < 0 else "same")

    return {
        "metrics": list(RANK_METRICS),
        "rows": rows,
        "ranked_count": len(ranked),
        "unranked": [row["name"] for row in rows if row["rank"] is None],
    }

