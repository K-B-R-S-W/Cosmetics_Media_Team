"""competitors/tiktok_ads.py — TikTok competitor ads from the Creative Center (P5 STEP 3a).

The T1 test showed the ranking is a market-wide list: 84% of rows carry no ``brandName`` and
the keyword input is not a brand filter. So a sweep runs three ranked lists for Sri Lanka
(reach, likes, CTR), matches EVERY returned ad against our competitors, and stores ONLY the
matches. Anything that does not match a competitor is discarded and never stored.

How a match is made (never a bare name, never a hashtag):
  * the ad's landing-page host equals (or is a subdomain of) the competitor's
    ``website_domain`` or one of its alternates;
  * the ad's advertiser name/handle equals the competitor's TikTok handle;
  * the caption contains the competitor's handle as an @mention.
A Mixsoon ad whose caption carries ``#glowskin`` therefore does NOT match "Glow Skin".

The ads land in ``competitor_ads`` with ``platform='tiktok'`` and
``source='tiktok_creative_center'``; the identity is the Creative Center ad id, so repeated
sweeps refresh the same row instead of duplicating it.

    python -m competitors.tiktok_ads --sweep            # live sweep (about $0.25)
    python -m competitors.tiktok_ads --dry-run          # print the plan, call no actor
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv

from competitors.domains import competitor_domains, matched_domain

logger = logging.getLogger("competitors.tiktok_ads")

_backend_root = Path(__file__).resolve().parent.parent
_env_file = _backend_root / ".env"
if _env_file.exists():
    load_dotenv(_env_file)

ACTOR = "silentflow/tiktok-creative-ads-scraper"
APIFY_BASE = "https://api.apify.com/v2"
COUNTRY = "Sri Lanka"
BEAUTY_INDUSTRY_ID = "14000000000"
PERIOD = "180"
SORTS = ("reach", "likes", "ctr")
MAX_ITEMS_PER_RUN = 100
SOURCE = "tiktok_creative_center"
# The actor charges about $0.0025 per ad plus $0.005 per run start, so a three-run sweep
# really costs about $0.60 (measured live on 2026-11-05: $0.188 per 100-ad run). The cap is
# checked BEFORE a run starts, using the published price, so a sweep never crosses it.
SWEEP_BUDGET_USD = float(os.getenv("TIKTOK_ADS_SWEEP_BUDGET_USD", "0.60"))
PRICE_PER_AD_USD = 0.0025
PRICE_PER_RUN_USD = 0.005


def estimated_run_cost(max_items: int = MAX_ITEMS_PER_RUN) -> float:
    """The published worst-case price of one run (never the observed one)."""
    return round(PRICE_PER_RUN_USD + PRICE_PER_AD_USD * int(max_items), 4)


def sweep_inputs(max_items: int = MAX_ITEMS_PER_RUN) -> list[dict]:
    """The three ranked lists one sweep runs (reach, likes, CTR)."""
    return [
        {
            "country": COUNTRY,
            "period": PERIOD,
            "sortBy": sort,
            "industries": [BEAUTY_INDUSTRY_ID],
            "objective": "all",
            "maxItems": int(max_items),
            "includeDetails": True,
        }
        for sort in SORTS
    ]


def _norm_handle(value) -> str:
    text = str(value or "").strip().lower()
    text = text.split("?")[0].rstrip("/")
    if "/" in text:
        text = text.rsplit("/", 1)[-1]
    text = text.lstrip("@")
    for suffix in ("officialpage", "official"):
        if text.endswith(suffix) and len(text) > len(suffix) + 2:
            text = text[: -len(suffix)]
    return re.sub(r"[^a-z0-9._]", "", text)


def competitor_handles(record: dict) -> set[str]:
    """The competitor's TikTok handles, normalised.

    Both the raw slug and the variant without a trailing "official" are kept, so an
    @mention of ``@spaceylonofficial`` matches as well as an advertiser name of
    ``spaceylon``.
    """
    handles = set()
    for value in (record.get("tiktok_handle"), record.get("profile_url"), record.get("handle")):
        text = str(value or "")
        if "tiktok.com" in text.lower() or text.startswith("@"):
            raw = re.sub(r"[^a-z0-9._]", "", text.split("?")[0].rstrip("/").rsplit("/", 1)[-1].lstrip("@").lower())
            if len(raw) >= 3:
                handles.add(raw)
            stripped = _norm_handle(text)
            if len(stripped) >= 3:
                handles.add(stripped)
    return handles



def match_ad(item: dict, competitors: list[dict]) -> tuple[dict, str] | None:
    """Which competitor this ad belongs to and HOW, or None (discard the ad).

    Pure and deterministic: the same payload always gives the same answer, and no match is
    ever made on a name or a hashtag alone.
    """
    landing = item.get("landingPageUrl") or item.get("landingDomain") or ""
    advertiser = _norm_handle(item.get("brandName") or item.get("authorName") or item.get("advertiser") or "")
    caption = str(item.get("adTitle") or item.get("text") or "").lower()

    for competitor in competitors:
        domains = competitor_domains(competitor)
        if domains:
            domain = matched_domain(landing, domains)
            if domain:
                return competitor, f"landing domain {domain}"

    for competitor in competitors:
        handles = competitor_handles(competitor)
        if handles and advertiser and advertiser in handles:
            return competitor, f"TikTok handle @{advertiser}"

    for competitor in competitors:
        for handle in sorted(competitor_handles(competitor)):
            if len(handle) < 4:
                continue
            if re.search(rf"@{re.escape(handle)}\b", caption):
                return competitor, f"@mention @{handle}"
    return None


def _metrics(item: dict) -> dict:
    """Only what the source really provides; never an invented spend/reach/impression."""
    return {
        "likes": item.get("likes"),
        "comments": item.get("comments"),
        "shares": item.get("shares"),
        "ctr_rank": item.get("ctrRank"),
        "ctr_top_percent": item.get("ctrTopPercent"),
        "reach_rank": item.get("reachRank"),
        "likes_rank": item.get("likesRank"),
        "budget_level": item.get("budgetLevel"),
        "retention_2s": item.get("retention2s"),
        "retention_6s": item.get("retention6s"),
        "retention_end": item.get("retentionEnd"),
        "countries_count": item.get("countriesCount"),
        "tiktok_ad_id": str(item.get("id") or ""),
        "match_method": None,
    }


def normalize_ad(item: dict, competitor_name: str, method: str) -> dict:
    """The ad row ``_upsert_ad`` stores (the same shape the Meta capture uses)."""
    metrics = _metrics(item)
    metrics["match_method"] = method
    cover = item.get("coverUrl")
    video = item.get("videoUrl720p") or item.get("videoUrl540p") or item.get("videoUrl480p")
    creative = [url for url in (cover, video) if isinstance(url, str) and url.startswith("http")]
    raw = dict(item)
    # The preview cache reads this generic key, so the cover survives the 6-hour URL expiry.
    if cover:
        raw["image_url"] = cover
    scraped = str(item.get("scrapedAt") or "")[:10] or None
    return {
        "ad_archive_id": str(item.get("id") or ""),
        "source": SOURCE,
        "ad_text": (item.get("adTitle") or "")[:1000] or None,
        "ad_format": "video",
        "cta_text": None,
        "publisher_platforms": ["tiktok"],
        "is_active": True,
        "start_date": scraped,
        "end_date": None,
        # No spend/reach/impression is invented for TikTok: they stay NULL.
        "reach_estimate": None,
        "spend_range": None,
        "budget_tier": item.get("budgetLevel"),
        "country_captured": item.get("countryCode") or "LK",
        "creative_urls": creative[:5],
        "ad_detail_url": item.get("url"),
        "metrics": metrics,
        "raw_json": raw,
        "competitor_name": competitor_name,
    }


def keep_matches(items: list[dict], competitors: list[dict]) -> list[dict]:
    """Every ad that belongs to a competitor, with its match method; the rest is dropped."""
    kept: list[dict] = []
    seen: set[str] = set()
    for item in items or []:
        ad_id = str(item.get("id") or "")
        if not ad_id or ad_id in seen:
            continue
        found = match_ad(item, competitors)
        if not found:
            continue
        competitor, method = found
        seen.add(ad_id)
        kept.append(normalize_ad(item, competitor["name"], method))
    return kept



def _load_competitors(db) -> list[dict]:
    """One record per brand with its TikTok handle and website domains."""
    rows = (
        db.table("competitors")
        .select("name,platform,handle,profile_url,website_domain,alternate_domains")
        .execute()
        .data
        or []
    )
    brands: dict[str, dict] = {}
    for row in rows:
        name = str(row.get("name") or "").strip()
        if not name:
            continue
        brand = brands.setdefault(
            name,
            {"name": name, "tiktok_handle": None, "website_domain": None, "alternate_domains": []},
        )
        if str(row.get("platform") or "").lower() == "tiktok":
            brand["tiktok_handle"] = row.get("profile_url") or row.get("handle")
        if row.get("website_domain") and not brand["website_domain"]:
            brand["website_domain"] = row.get("website_domain")
        if row.get("alternate_domains") and not brand["alternate_domains"]:
            brand["alternate_domains"] = row.get("alternate_domains")
    return list(brands.values())


def run_actor(run_input: dict, *, token: str | None = None, timeout_sec: int = 900) -> tuple[list[dict], dict]:
    """Run the actor once and return (items, run info). The token stays in a header."""
    import time

    import requests

    auth = token or (os.getenv("APIFY_API_TOKEN_TIKTOK_ADS_1") or "").strip()
    if not auth:
        raise RuntimeError("APIFY_API_TOKEN_TIKTOK_ADS_1 is not set")
    session = requests.Session()
    session.headers["Authorization"] = f"Bearer {auth}"
    actor_path = ACTOR.replace("/", "~")
    started = session.post(f"{APIFY_BASE}/acts/{actor_path}/runs", json=run_input, timeout=120)
    if started.status_code >= 300:
        raise RuntimeError(f"actor start failed: HTTP {started.status_code}")
    run = started.json()["data"]
    deadline = time.time() + timeout_sec
    status = run.get("status")
    while status in ("READY", "RUNNING") and time.time() < deadline:
        time.sleep(6)
        status = session.get(f"{APIFY_BASE}/actor-runs/{run['id']}", timeout=60).json()["data"].get("status")
    info = session.get(f"{APIFY_BASE}/actor-runs/{run['id']}", timeout=60).json()["data"]
    items = session.get(
        f"{APIFY_BASE}/datasets/{run['defaultDatasetId']}/items",
        params={"clean": "true", "format": "json"},
        timeout=180,
    ).json()
    return items, {
        "run_id": run["id"],
        "status": info.get("status"),
        "cost_usd": float(info.get("usageTotalUsd") or 0.0),
    }


def _per_competitor(kept: list[dict]) -> dict:
    summary: dict[str, dict] = {}
    for ad in kept:
        entry = summary.setdefault(ad["competitor_name"], {"ads": 0, "methods": []})
        entry["ads"] += 1
        method = (ad.get("metrics") or {}).get("match_method")
        if method and method not in entry["methods"]:
            entry["methods"].append(method)
    return summary


def store_ads(db, ads: list[dict], *, capture_id: str, now: str | None = None) -> int:
    """Upsert the kept ads through the existing capture writer (stable ids, snapshots)."""
    from competitors.ad_capture import _insert_ad_snapshot, _upsert_ad

    now = now or datetime.now(timezone.utc).isoformat()
    stored = 0
    for ad in ads:
        ad_id = _upsert_ad(db, ad["competitor_name"], "tiktok", ad, now)
        if not ad_id:
            continue
        try:
            _insert_ad_snapshot(db, ad_id, capture_id, ad, now, ads_per_competitor=None)
        except Exception as exc:  # a snapshot failure must not lose the ad row
            logger.warning("TikTok ad snapshot skipped: %s", type(exc).__name__)
        stored += 1
    return stored


def sweep(*, db=None, max_items: int = MAX_ITEMS_PER_RUN, budget_usd: float = SWEEP_BUDGET_USD,
          fetch=None) -> dict:
    """One sweep: three ranked lists, keep only competitor matches, store them.

    ``fetch`` is injectable for tests (``fetch(run_input) -> (items, info)``).
    """
    from db.client import get_db

    db = db or get_db()
    competitors = _load_competitors(db)
    run = fetch or run_actor
    now = datetime.now(timezone.utc).isoformat()
    capture_id = str(uuid.uuid4())
    cost = 0.0
    runs = 0
    seen = 0
    kept: list[dict] = []
    stopped_early = False

    for run_input in sweep_inputs(max_items):
        # The ceiling is checked against the PUBLISHED price of the next run, so the
        # sweep cannot cross it (it used to overshoot by one run).
        if cost + estimated_run_cost(run_input["maxItems"]) > budget_usd:
            stopped_early = True
            break
        items, info = run(run_input)
        runs += 1
        cost += float(info.get("cost_usd") or 0.0)
        seen += len(items or [])
        kept.extend(keep_matches(items, competitors))

    stored = store_ads(db, kept, capture_id=capture_id, now=now)
    status = {
        "source": "SilentFlow",
        "runs": runs,
        "ads_seen": seen,
        "matched": len(kept),
        "stored": stored,
        "cost_usd": round(cost, 4),
        "stopped_early": stopped_early,
        "per_competitor": _per_competitor(kept),
    }
    logger.info("TikTok sweep done: %s", json.dumps({k: v for k, v in status.items() if k != "per_competitor"}))
    return status


def sweep_for_check(db=None, *, max_items: int = MAX_ITEMS_PER_RUN) -> dict:
    """The Check-progress step: run the sweep only when TIKTOK_ADS_ENABLED=1."""
    if (os.getenv("TIKTOK_ADS_ENABLED") or "").strip() != "1":
        return {
            "source": "SilentFlow",
            "runs": 0,
            "matched": 0,
            "stored": 0,
            "cost_usd": 0.0,
            "skipped": "TIKTOK_ADS_ENABLED is not 1",
        }
    return sweep(db=db, max_items=max_items)


def status_line(status: dict) -> str:
    """One honest line per source for the check result."""
    if status.get("skipped"):
        return f"{status.get('source', 'SilentFlow')}: skipped ({status['skipped']})"
    return (
        f"{status.get('source', 'SilentFlow')}: {status.get('runs', 0)} runs, "
        f"{status.get('matched', 0)} matched"
    )


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m competitors.tiktok_ads")
    parser.add_argument("--sweep", action="store_true", help="Run one live sweep (about $0.25)")
    parser.add_argument("--dry-run", action="store_true", help="Print the plan; calls no actor")
    args = parser.parse_args(argv)

    if args.dry_run or not args.sweep:
        for run_input in sweep_inputs():
            print("[PLAN]", json.dumps(run_input, ensure_ascii=False))
        print(f"[PLAN] budget ceiling ${SWEEP_BUDGET_USD:.2f}; no actor was called")
        return 0

    print(json.dumps(sweep(), indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

