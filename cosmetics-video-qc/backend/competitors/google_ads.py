"""P8 — Google Search / Display / YouTube competitor ads from the Ads Transparency Center.

Only ads that match a competitor are stored. The chosen actor is
``automation-lab/google-ads-scraper`` because it supports region ``LK`` and returned
8/16 competitors in the probe. The free-plan video supplement uses
``unseenuser/google-ads`` (5 rows/run) to recover the YouTube video id/duration; if it
is unavailable the card/popup falls back to the Transparency Center creative link.
"""

from __future__ import annotations

import argparse
import json
import os
import re
from datetime import datetime, timedelta, timezone

from apify_client import ApifyClient

from competitors.ad_fingerprint import normalize_text
from competitors.preview_cache import cache_post_thumbnail
from db.client import get_db

GOOGLE_ACTOR = "automation-lab/google-ads-scraper"
GOOGLE_VIDEO_ACTOR = "unseenuser/google-ads"
PLATFORM = "google"
SOURCE = "google_ads_transparency"
PRICE_PER_AD = 0.0013
VIDEO_ROW_PRICE = 0.00498
DEFAULT_BUDGET = 0.50
DEFAULT_MAX_ADS = 10
VIDEO_ROWS_PER_RUN = 5


def enabled() -> bool:
    return os.getenv("GOOGLE_ADS_ENABLED", "0").strip().lower() in ("1", "true", "yes", "on")


def budget_usd() -> float:
    try:
        return max(0.0, float(os.getenv("GOOGLE_ADS_BUDGET_USD", str(DEFAULT_BUDGET))))
    except (TypeError, ValueError):
        return DEFAULT_BUDGET


def max_ads_per_advertiser() -> int:
    try:
        return max(1, int(os.getenv("GOOGLE_ADS_MAX_ADS", str(DEFAULT_MAX_ADS))))
    except (TypeError, ValueError):
        return DEFAULT_MAX_ADS


def _token() -> str:
    for name in (
        "APIFY_API_TOKEN_GOOGLE_ADS_1",
        "APIFY_API_TOKEN_GOOGLE_ADS_2",
        "APIFY_API_TOKEN_GOOGLE_ADS",
    ):
        value = os.getenv(name)
        if value:
            return value
    return ""


def _client():
    token = _token()
    if not token:
        raise ValueError("APIFY_API_TOKEN_GOOGLE_ADS_1 is not set")
    return ApifyClient(token)


def _domain(value) -> str:
    raw = str(value or "").strip().lower()
    raw = re.sub(r"^https?://", "", raw)
    raw = raw.split("/")[0].split("?")[0]
    return raw[4:] if raw.startswith("www.") else raw


def _date(value):
    raw = str(value or "").strip()
    return raw[:10] if raw else None


def _duration(value):
    raw = str(value or "").strip()
    if not raw:
        return None
    if re.fullmatch(r"\d+(\.\d+)?", raw):
        return int(float(raw))
    match = re.fullmatch(r"(\d+):(\d{1,2})(?::(\d{1,2}))?", raw)
    if not match:
        return None
    first, second, third = match.groups()
    if third is not None:
        return int(first) * 3600 + int(second) * 60 + int(third)
    return int(first) * 60 + int(second)


def _youtube_id(value) -> str | None:
    raw = str(value or "")
    match = re.search(r"(?:v=|youtu\.be/|/shorts/|/embed/)([A-Za-z0-9_-]{11})", raw)
    return match.group(1) if match else None


def _surface(ad_format: str, platform) -> str:
    fmt = str(ad_format or "").lower()
    plat = str(platform or "").lower()
    if "youtube" in plat or fmt == "video":
        return "youtube"
    if fmt == "text":
        return "search"
    return "display"


def _image_urls(item: dict) -> list[str]:
    urls = []
    for value in item.get("mediaUrls") or []:
        text = str(value or "").strip()
        if text.startswith("http") and text not in urls:
            urls.append(text)
    image = str(item.get("imageUrl") or "").strip()
    if image.startswith("http") and image not in urls:
        urls.insert(0, image)
    return urls


def _targets(db, competitor_ids: list[str] | None = None, *, only_own: bool = False, domain_filter: str | None = None) -> list[dict]:
    rows = (
        db.table("competitors")
        .select("id,name,website_domain,alternate_domains,is_active,is_own")
        .execute()
        .data
        or []
    )
    selected = set(competitor_ids or [])
    grouped: dict[str, dict] = {}
    for row in rows:
        if row.get("is_active") is False:
            continue
        if selected and str(row.get("id")) not in selected:
            continue
        # P26: own-brand-only and single-domain plans.
        if only_own and row.get("is_own") is not True:
            continue
        name = str(row.get("name") or "").strip()
        if not name:
            continue
        target = grouped.setdefault(name, {"name": name, "primary": "", "domains": []})
        domain = _domain(row.get("website_domain"))
        if domain and not target["primary"]:
            target["primary"] = domain
        for alt in row.get("alternate_domains") or []:
            alt = _domain(alt)
            if alt and alt not in target["domains"]:
                target["domains"].append(alt)
    for target in grouped.values():
        if target["primary"] and target["primary"] not in target["domains"]:
            target["domains"].insert(0, target["primary"])
    wanted = _domain(domain_filter) if domain_filter else ""
    return [
        target for target in grouped.values()
        if target["domains"] and (not wanted or wanted in target["domains"])
    ]


def _last_successful_run(db):
    rows = (
        db.table("scraper_runs")
        .select("finished_at")
        .eq("platform", PLATFORM)
        .eq("source", SOURCE)
        .in_("status", ["success", "partial"])
        .order("finished_at", desc=True)
        .limit(5)
        .execute()
        .data
        or []
    )
    return next((row.get("finished_at") for row in rows if row.get("finished_at")), None)


def _window(db) -> tuple[str, str]:
    today = datetime.now(timezone.utc).date()
    last = _last_successful_run(db)
    if last:
        try:
            start = datetime.fromisoformat(str(last).replace("Z", "+00:00")).date() - timedelta(days=60)
        except ValueError:
            start = today - timedelta(days=60)
    else:
        start = today - timedelta(days=365)
    return start.isoformat(), today.isoformat()


def _other_competitor(advertiser: str, targets: list[dict], current: str) -> str | None:
    name = normalize_text(advertiser)
    if not name:
        return None
    for target in targets:
        if target["name"] == current:
            continue
        other = normalize_text(target["name"])
        if other and other in name:
            return target["name"]
    return None


def _match(item: dict, targets: list[dict], all_targets: list[dict] | None = None) -> tuple[str | None, str | None]:
    advertiser = normalize_text(item.get("advertiserName"))
    advertiser_domain = _domain(item.get("domain") or item.get("advertiserDomain"))
    landing = _domain(item.get("landingDomain") or item.get("destinationUrl") or item.get("landingUrl"))
    others = all_targets or targets
    for target in targets:
        domains = target["domains"]
        if advertiser and advertiser == normalize_text(target["name"]) and landing in domains:
            return target["name"], f"name+landing={landing}"
        if advertiser_domain and advertiser_domain in domains:
            return target["name"], f"advertiser_domain={advertiser_domain}"
        if landing and landing in domains:
            other = _other_competitor(advertiser, others, target["name"])
            if other:
                return None, f"reseller_conflict={other}"
            return target["name"], f"landing_domain={landing}"
    return None, None


def _payload(item: dict, competitor: str, match_method: str, video_detail: dict | None) -> dict | None:
    creative_id = str(item.get("creativeId") or "").strip()
    if not creative_id:
        return None
    ad_format = str(item.get("adFormat") or item.get("format") or "").lower()
    surface = _surface(ad_format, item.get("platform"))
    headline = str(item.get("headline") or "").strip()
    description = str(item.get("body") or item.get("description") or item.get("adText") or "").strip()
    landing_domain = _domain(item.get("landingDomain") or item.get("destinationUrl") or item.get("landingUrl"))
    landing_url = str(item.get("destinationUrl") or item.get("landingUrl") or "").strip()
    if not landing_url and landing_domain:
        landing_url = f"https://{landing_domain}"
    video_url = str((video_detail or {}).get("videoUrl") or "").strip()
    video_id = _youtube_id(video_url) or _youtube_id(item.get("videoUrl"))
    duration = _duration((video_detail or {}).get("videoDuration") or item.get("videoDuration"))
    image_urls = _image_urls(item)
    if video_id:
        poster = f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"
        if poster not in image_urls:
            image_urls.insert(0, poster)
    regions = item.get("shownCountries")
    if not regions:
        regions = [item.get("region")] if item.get("region") else []
    first_shown = _date(item.get("firstShown"))
    last_shown = _date(item.get("lastShown"))
    return {
        "competitor_name": competitor,
        "platform": PLATFORM,
        "ad_archive_id": creative_id,
        "source": SOURCE,
        "ad_text": (f"{headline}\n{description}".strip() or None),
        "ad_format": ad_format or None,
        "cta_text": item.get("callToAction") or None,
        "publisher_platforms": [PLATFORM],
        "is_active": True,
        "start_date": first_shown,
        "end_date": last_shown,
        "reach_estimate": None,
        "spend_range": None,
        "budget_tier": None,
        "country_captured": "LK",
        "creative_urls": image_urls,
        "ad_detail_url": item.get("adUrl"),
        "last_seen_at": datetime.now(timezone.utc).isoformat(),
        "headline": headline or None,
        "description": description or None,
        "landing_url": landing_url or None,
        "youtube_video_id": video_id,
        "youtube_duration_seconds": duration,
        "image_urls": image_urls,
        "advertiser_id": item.get("advertiserId"),
        "advertiser_name": item.get("advertiserName"),
        "regions": regions,
        "first_shown": first_shown,
        "last_shown": last_shown,
        "variations_count": (video_detail or {}).get("variationsCount") or item.get("variationsCount"),
        "surface": surface,
        "match_method": match_method,
        "metrics": {
            "days_shown": item.get("daysShown"),
            "is_verified": item.get("isVerified"),
            "preview_url": item.get("previewUrl"),
            "region_stats": item.get("regionStats"),
            "shown_countries": item.get("shownCountries"),
            "surface": surface,
            "match_method": match_method,
            "youtube_duration_seconds": duration,
        },
        "raw_json": {**item, "video_detail": video_detail or None},
    }


def _call_actor(client, actor_id: str, run_input: dict) -> tuple[list[dict], float]:
    run = client.actor(actor_id).call(run_input=run_input)
    dataset_id = getattr(run, "default_dataset_id", None)
    items = list(client.dataset(dataset_id).iterate_items()) if dataset_id else []
    cost = float(getattr(run, "usage_total_usd", None) or 0.0)
    return items, cost


def _video_map(client, target: dict, budget: float, spent: float, domains: list[str] | None = None) -> tuple[dict, float, bool]:
    estimate = VIDEO_ROWS_PER_RUN * VIDEO_ROW_PRICE
    if spent + estimate > budget:
        return {}, 0.0, False
    try:
        items, cost = _call_actor(client, GOOGLE_VIDEO_ACTOR, {
            "advertisers": domains or target["domains"],
            "brandAccountSelection": "all",
            "maxAdsPerAdvertiser": 20,
            "fetchFullCreative": True,
            "regions": [],
            "platform": "youtube",
        })
    except Exception:
        return {}, 0.0, False
    video_map = {}
    for item in items:
        creative_id = str(item.get("creativeId") or "").strip()
        regions = str(item.get("regions") or "")
        if creative_id and ("Sri Lanka" in regions or "LK" in regions):
            video_map[creative_id] = item
    return video_map, cost, True


def status_line(result: dict) -> str:
    return (
        f"Google ads: {result.get('competitors_searched', 0)} competitors searched, "
        f"{result.get('with_ads', 0)} with ads, spend ${float(result.get('spend_usd') or 0):.4f}"
    )


def sweep(db=None, *, competitor_ids: list[str] | None = None, force: bool = False, only_own: bool = False, domain_filter: str | None = None, days: int | None = None, insert_only: bool = False) -> dict:
    db = db or get_db()
    if not force and not enabled():
        return {
            "source": "Google Ads",
            "skipped": "GOOGLE_ADS_ENABLED is not 1",
            "lines": ["Google ads: disabled"],
            "competitors_searched": 0,
            "with_ads": 0,
            "spend_usd": 0.0,
        }
    if not _token():
        return {
            "source": "Google Ads",
            "error": "APIFY_API_TOKEN_GOOGLE_ADS_1 is not set",
            "lines": ["Google ads: token not set"],
            "competitors_searched": 0,
            "with_ads": 0,
            "spend_usd": 0.0,
        }

    budget = budget_usd()
    max_ads = max_ads_per_advertiser()
    all_targets = _targets(db)
    targets = _targets(db, competitor_ids, only_own=only_own, domain_filter=domain_filter)
    shown_after, shown_before = _window(db)
    client = _client()
    spent = 0.0
    run_id = None
    try:
        run = db.table("scraper_runs").insert({
            "platform": PLATFORM,
            "run_type": "competitor_ads",
            "source": SOURCE,
            "status": "running",
            "started_at": datetime.now(timezone.utc).isoformat(),
            "details": {"competitors": [target["name"] for target in targets], "window": [shown_after, shown_before]},
        }).execute().data or []
        run_id = run[0].get("id") if run else None
    except Exception:
        run_id = None

    estimate = len(targets) * max_ads * PRICE_PER_AD
    if spent + estimate > budget:
        max_ads = max(1, int((budget - spent) / max(1, len(targets)) / PRICE_PER_AD))
        estimate = len(targets) * max_ads * PRICE_PER_AD
    skipped = []
    items = []
    actor_error = None
    if targets and spent + estimate <= budget:
        try:
            items, cost = _call_actor(client, GOOGLE_ACTOR, {
                "domains": [domain for target in targets for domain in target["domains"]],
                "region": "LK",
                "platform": "",
                "adFormats": [],
                "maxAds": max_ads,
                "shownAfter": shown_after,
                "shownBefore": shown_before,
                "includeRegionStats": True,
            })
            spent += cost
        except Exception as exc:
            actor_error = f"{type(exc).__name__}: {exc}"
    else:
        skipped = [target["name"] for target in targets]

    per_competitor: dict[str, dict] = {}
    payloads = []
    for item in items:
        competitor, match_method = _match(item, targets, all_targets)
        if not competitor:
            continue
        row = per_competitor.setdefault(competitor, {"ads": 0, "formats": {}, "video": 0})
        row["ads"] += 1
        fmt = str(item.get("adFormat") or "").lower()
        row["formats"][fmt or "?"] = row["formats"].get(fmt or "?", 0) + 1
        if fmt == "video":
            row["video"] += 1
        payloads.append((item, competitor, match_method))

    # Free-plan video supplement, only for competitors that returned video ads.
    video_domains: dict[str, set[str]] = {}
    for item, competitor, _match_method in payloads:
        if str(item.get("adFormat") or "").lower() == "video":
            landing = _domain(item.get("landingDomain") or item.get("destinationUrl") or item.get("landingUrl"))
            if landing:
                video_domains.setdefault(competitor, set()).add(landing)
    video_targets = [target for target in targets if per_competitor.get(target["name"], {}).get("video")]
    video_map = {}
    for target in video_targets:
        mapped, cost, ran = _video_map(
            client, target, budget, spent, sorted(video_domains.get(target["name"]) or []),
        )
        if not ran:
            skipped.append(target["name"])
            continue
        spent += cost
        video_map.update(mapped)

    ads = []
    for item, competitor, match_method in payloads:
        video_detail = video_map.get(str(item.get("creativeId") or ""))
        payload = _payload(item, competitor, match_method, video_detail)
        if payload and days:
            cutoff = datetime.now(timezone.utc).date() - timedelta(days=int(days))
            def _day(value):
                try:
                    return datetime.fromisoformat(str(value)[:10]).date()
                except Exception:
                    return None
            first, last = _day(payload.get("start_date")), _day(payload.get("end_date"))
            if not ((first and first >= cutoff) or (last and last >= cutoff)):
                continue
        if payload:
            thumb = (payload.get("image_urls") or [None])[0]
            if thumb:
                cached = cache_post_thumbnail({
                    "platform": PLATFORM,
                    "post_url": payload.get("ad_detail_url"),
                    "thumbnail_url": thumb,
                })
                payload["metrics"].update({
                    key: value for key, value in cached.items()
                    if key in ("preview_cache_key", "preview_cache_url", "preview_source_url")
                })
            ads.append(payload)

    added = 0
    updated = 0
    if ads:
        existing = set()
        creative_ids = [ad["ad_archive_id"] for ad in ads]
        for start in range(0, len(creative_ids), 100):
            rows = (
                db.table("competitor_ads")
                .select("ad_archive_id")
                .eq("platform", PLATFORM)
                .in_("ad_archive_id", creative_ids[start:start + 100])
                .execute()
                .data
                or []
            )
            existing.update(str(row.get("ad_archive_id")) for row in rows)
        db.table("competitor_ads").upsert(ads, on_conflict="platform,ad_archive_id", ignore_duplicates=insert_only).execute()
        added = sum(1 for ad in ads if ad["ad_archive_id"] not in existing)
        updated = 0 if insert_only else len(ads) - added

    result = {
        "source": "Google Ads",
        "run_id": run_id,
        "competitors_searched": len(targets) - len([name for name in skipped if name in {t['name'] for t in targets}]),
        "with_ads": sum(1 for row in per_competitor.values() if row["ads"]),
        "ads_added": added,
        "ads_updated": updated,
        "spend_usd": round(spent, 6),
        "skipped_competitors": sorted(set(skipped)),
        "per_competitor": per_competitor,
        "window": [shown_after, shown_before],
        "max_ads": max_ads,
        "error": actor_error,
    }
    result["lines"] = [status_line(result)]
    if actor_error:
        result["lines"].append(f"Google ads: {actor_error}")
    if skipped:
        result["lines"].append(f"Google ads: not searched: {', '.join(sorted(set(skipped)))}")

    if run_id:
        status = "success" if not actor_error and ads else ("partial" if ads else "error")
        try:
            db.table("scraper_runs").update({
                "status": status,
                "posts_added": len(ads),
                "error_msg": actor_error,
                "finished_at": datetime.now(timezone.utc).isoformat(),
                "details": {
                    "competitors": [target["name"] for target in targets],
                    "window": [shown_after, shown_before],
                    "per_competitor": per_competitor,
                    "skipped": sorted(set(skipped)),
                    "spend_usd": result["spend_usd"],
                },
            }).eq("id", run_id).execute()
        except Exception:
            pass
    return result


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Sweep Google Search/Display/YouTube competitor ads.")
    parser.add_argument("--sweep", action="store_true", help="run one Google Ads Transparency sweep")
    parser.add_argument("--force", action="store_true", help="run even when GOOGLE_ADS_ENABLED is off")
    parser.add_argument("--budget", type=float, default=None, help="override GOOGLE_ADS_BUDGET_USD for this run")
    parser.add_argument("--competitor", action="append", default=[], help="limit to one competitor id (repeatable)")
    parser.add_argument("--only-own", action="store_true", help="capture only is_own brands (Settings > Our brands)")
    parser.add_argument("--domain", default="", help="capture one website domain only (e.g. cosmetics.lk)")
    parser.add_argument("--plan", action="store_true", help="print targets and the estimated cost, then exit")
    parser.add_argument("--days", type=int, default=None, help="keep ads shown within N days")
    parser.add_argument("--insert-only", action="store_true", help="Never update an existing ad row")
    args = parser.parse_args(argv)
    if args.plan or not args.sweep:
        targets = _targets(get_db(), only_own=args.only_own, domain_filter=args.domain or None)
        estimate = round(len(targets) * (max_ads_per_advertiser() * PRICE_PER_AD + VIDEO_ROW_PRICE), 4)
        print(json.dumps({
            "targets": [{"name": target["name"], "domains": target["domains"]} for target in targets],
            "max_ads_per_target": max_ads_per_advertiser(),
            "estimated_usd": estimate,
            "budget_usd": budget_usd(),
        }, indent=1))
        return 0
    if args.budget is not None:
        os.environ["GOOGLE_ADS_BUDGET_USD"] = str(args.budget)
    result = sweep(competitor_ids=args.competitor or None, force=args.force, only_own=args.only_own, domain_filter=args.domain or None, days=args.days, insert_only=args.insert_only)
    print(json.dumps(result, ensure_ascii=False, default=str))
    return 0 if not result.get("error") else 1


if __name__ == "__main__":
    raise SystemExit(main())
