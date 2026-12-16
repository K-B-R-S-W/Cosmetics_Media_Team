"""competitors/tiktok_ads.py — TikTok competitor ads from the Creative Center (P5 STEP 3a).

P5.2: the sweep is now an AUTOMATIC BRAND SEARCH, the same search a person does by hand in
the Creative Center: a brand-name keyword, Sri Lanka, Last 180 days, sorted "For You". The
P5.2 STEP 0 probe (keyword "Janet") returned all three Janet ads, including the ad the user
found manually, while a wide ranked sweep with country+industry filters returned two.

So the default sweep builds 2-4 keywords per competitor from the competitors table (name,
TikTok handle, website domain stem, plus the optional ``search_keywords`` list), sends them
BATCHED in one actor run per competitor (the actor tags every item with the ``searchQuery``
that produced it), keeps ONLY ads that match a competitor, and stores nothing else.

How a match is made (never a bare name, never a hashtag):
  * the ad's landing-page host equals (or is a subdomain of) the competitor's
    ``website_domain`` or one of its alternates;
  * the ad's advertiser name/handle equals the competitor's TikTok handle;
  * the caption contains the competitor's handle as an @mention;
  * the ad's ``brandName`` equals the competitor name once normalised (lowercase, no spaces
    or punctuation, no "lk"/"official"/"pvt"/"ltd") AND the ad ran in LK.
A Mixsoon ad whose caption carries ``#glowskin`` therefore does NOT match "Glow Skin".

The first run per competitor covers 180 days; once a competitor has been searched by a
successful run it moves to a 30-day window. The old wide ranked sweep is still available
behind ``TIKTOK_ADS_WIDE_SWEEP=1`` (default off, to save money).

    python -m competitors.tiktok_ads --sweep            # live brand search (about $0.02/competitor)
    python -m competitors.tiktok_ads --dry-run          # print the keywords, call no actor
    python -m competitors.tiktok_ads --sweep --wide     # the old three-list ranked sweep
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
from competitors.search_keywords import competitor_search_keywords

logger = logging.getLogger("competitors.tiktok_ads")

_backend_root = Path(__file__).resolve().parent.parent
_env_file = _backend_root / ".env"
if _env_file.exists():
    load_dotenv(_env_file)

ACTOR = "silentflow/tiktok-creative-ads-scraper"
APIFY_BASE = "https://api.apify.com/v2"
COUNTRY = "Sri Lanka"
BEAUTY_INDUSTRY_ID = "14000000000"
SORTS = ("reach", "likes", "ctr")
MAX_ITEMS_PER_RUN = 100
SOURCE = "tiktok_creative_center"

# --- the brand search (P5.2) --------------------------------------------------------------
SEARCH_SORT = "for_you"          # "For You (Creative Center picks)" — the manual search order
SEARCH_FIRST_PERIOD = "180"      # a competitor that was never searched
SEARCH_LATER_PERIOD = "30"       # a competitor a successful run already covered
DEFAULT_SEARCH_MAX_ITEMS = 20
#: The scraper_runs row this mode writes (so the next run knows who was already searched).
RUN_PLATFORM = "tiktok_ads"
RUN_TYPE = "tiktok_ads_brand_search"
SOURCE_LABEL = "TikTok brand search"
WIDE_SOURCE_LABEL = "SilentFlow"

# The actor charges about $0.0025 per ad plus $0.005 per run start (measured live on
# 2026-11-06: an 8-ad run cost $0.025, a 20-ad run $0.055). The cap is checked BEFORE a run
# starts, using the published price, so a sweep can never overshoot it.
PRICE_PER_AD_USD = 0.0025
PRICE_PER_RUN_USD = 0.005


def _env_float(name: str, default: float) -> float:
    """A positive float from the environment, falling back when it is empty or invalid."""
    raw = (os.getenv(name) or "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    return value if value > 0 else default


def _env_int(name: str, default: int) -> int:
    raw = (os.getenv(name) or "").strip()
    if not raw:
        return default
    try:
        value = int(float(raw))
    except ValueError:
        return default
    return value if value > 0 else default


#: TIKTOK_ADS_SWEEP_BUDGET_USD (default 1.00): the ceiling for one sweep, in USD.
SWEEP_BUDGET_USD = _env_float("TIKTOK_ADS_SWEEP_BUDGET_USD", 1.00)


def search_max_items() -> int:
    """How many ads one brand-search run may return (TIKTOK_ADS_SEARCH_MAX_ITEMS)."""
    return _env_int("TIKTOK_ADS_SEARCH_MAX_ITEMS", DEFAULT_SEARCH_MAX_ITEMS)


def wide_sweep_enabled() -> bool:
    """The old three-list ranked sweep, off unless TIKTOK_ADS_WIDE_SWEEP=1."""
    return (os.getenv("TIKTOK_ADS_WIDE_SWEEP") or "").strip() == "1"


def estimated_run_cost(max_items: int = MAX_ITEMS_PER_RUN) -> float:
    """The published worst-case price of one run (never the observed one)."""
    return round(PRICE_PER_RUN_USD + PRICE_PER_AD_USD * int(max_items), 4)



def sweep_inputs(max_items: int = MAX_ITEMS_PER_RUN) -> list[dict]:
    """The three ranked lists the WIDE sweep runs (reach, likes, CTR) — off by default."""
    from config.company_profile import get_profile

    # The Beauty & Personal Care filter is the original company's market.
    industries = {"industries": [BEAUTY_INDUSTRY_ID]} if get_profile() is None else {}
    return [
        {
            "country": COUNTRY,
            "period": SEARCH_FIRST_PERIOD,
            "sortBy": sort,
            **industries,
            "objective": "all",
            "maxItems": int(max_items),
            "includeDetails": True,
        }
        for sort in SORTS
    ]


def search_input(keywords: list[str], *, period: str = SEARCH_FIRST_PERIOD,
                 max_items: int | None = None) -> dict:
    """The exact input the manual search used: keywords, Sri Lanka, 180/30 days, For You.

    No industry filter and no objective filter, because the manual search had none — the
    P5.2 STEP 0 probe showed the industry filter returns the same Janet ads but is one more
    assumption that can silently drop an ad. ``keywords`` is a list, so one run covers all
    of a competitor's keywords and every returned item carries its own ``searchQuery``.
    """
    return {
        "keywords": [str(keyword) for keyword in keywords],
        "country": COUNTRY,
        "period": str(period),
        "sortBy": SEARCH_SORT,
        "maxItems": int(max_items if max_items is not None else search_max_items()),
        "includeDetails": True,
    }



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



def _brand_key(value) -> str:
    """A brand name reduced to its comparison key: lowercase, no punctuation, no legal tail.

    ``"Blushme.lk"`` -> ``blushme``, ``"spaceylonofficial"`` -> ``spaceylon``,
    ``"Real Cosmetics (Pvt) Ltd"`` -> ``realcosmetics``. The suffixes are only removed while
    something longer than two characters would be left, so ``silk`` stays ``silk``.
    """
    text = re.sub(r"[^a-z0-9]", "", str(value or "").lower())
    changed = True
    while changed and text:
        changed = False
        for suffix in ("officialpage", "official", "pvtltd", "pvt", "ltd", "lk"):
            if text.endswith(suffix) and len(text) > len(suffix) + 2:
                text = text[: -len(suffix)]
                changed = True
                break
    return text


def ran_in_lk(item: dict) -> bool:
    """Did this ad run in Sri Lanka? The actor reports the market and the country list."""
    if str(item.get("countryCode") or "").upper() == "LK":
        return True
    countries = item.get("countries") or []
    if isinstance(countries, str):
        countries = [countries]
    return any(str(code).strip().upper() in ("LK", "LKA") for code in countries)


def match_ad(item: dict, competitors: list[dict]) -> tuple[dict, str] | None:
    """Which competitor this ad belongs to and HOW, or None (discard the ad).

    Pure and deterministic: the same payload always gives the same answer, and no match is
    ever made on a hashtag or on a name inside a longer word. A one-word generic name
    (Janet, Glow Skin, Real Cosmetics) only matches through a domain, a handle, an @mention,
    or an exact normalised ``brandName`` for an ad that ran in LK.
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

    # The brandName rule: the actor leaves brandName empty on most rows, but when it is set
    # it names the advertiser. It is an EXACT normalised match and the ad must have run in
    # LK, so "Janet" never matches a US ad and "Glow Skin" never matches #glowskin.
    brand = _brand_key(item.get("brandName"))
    if len(brand) >= 4 and ran_in_lk(item):
        for competitor in competitors:
            if _brand_key(competitor.get("name")) == brand:
                return competitor, f"brand name {str(item.get('brandName')).strip()} (LK)"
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
    """One record per brand with its TikTok handle, website domains and extra keywords."""
    rows = (
        db.table("competitors")
        .select(
            "name,platform,handle,profile_url,website_domain,alternate_domains,"
            "search_keywords,is_active"
        )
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
            {"name": name, "tiktok_handle": None, "website_domain": None,
             "alternate_domains": [], "search_keywords": [], "active": True},
        )
        if row.get("is_active") is False:
            brand["active"] = False
        if str(row.get("platform") or "").lower() == "tiktok":
            brand["tiktok_handle"] = row.get("profile_url") or row.get("handle")
        if row.get("website_domain") and not brand["website_domain"]:
            brand["website_domain"] = row.get("website_domain")
        if row.get("alternate_domains") and not brand["alternate_domains"]:
            brand["alternate_domains"] = row.get("alternate_domains")
        if row.get("search_keywords") and not brand["search_keywords"]:
            brand["search_keywords"] = row["search_keywords"]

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


def store_ads(db, ads: list[dict], *, capture_id: str, now: str | None = None, insert_only: bool = False) -> int:
    """Upsert the kept ads through the existing capture writer (stable ids, snapshots)."""
    from competitors.ad_capture import _insert_ad_snapshot, _upsert_ad

    now = now or datetime.now(timezone.utc).isoformat()
    stored = 0
    for ad in ads:
        ad_id = _upsert_ad(db, ad["competitor_name"], "tiktok", ad, now, insert_only=insert_only)
        if not ad_id:
            continue
        try:
            _insert_ad_snapshot(db, ad_id, capture_id, ad, now, ads_per_competitor=None)
        except Exception as exc:  # a snapshot failure must not lose the ad row
            logger.warning("TikTok ad snapshot skipped: %s", type(exc).__name__)
        stored += 1
    return stored


def search_plan(competitors: list[dict]) -> list[dict]:
    """One entry per competitor: its name and the keywords to search (empty ones dropped)."""
    plan: list[dict] = []
    for competitor in competitors:
        keywords = competitor_search_keywords(competitor)
        if not keywords:
            continue
        plan.append({"name": competitor["name"], "keywords": keywords})
    return plan


def keyword_report(plan: list[dict]) -> dict:
    """The final keyword list per competitor (dry run and live report)."""
    return {entry["name"]: entry["keywords"] for entry in plan}


def _last_successful_search(db) -> dict | None:
    """The last successful brand-search run row, or None (then every competitor gets 180)."""
    try:
        rows = (
            db.table("scraper_runs")
            .select("id,status,source,started_at,finished_at")
            .eq("platform", RUN_PLATFORM)
            .eq("status", "success")
            .order("finished_at", desc=True)
            .limit(1)
            .execute()
            .data
            or []
        )
    except Exception as exc:
        logger.warning("TikTok search history unavailable: %s", type(exc).__name__)
        return None
    row = rows[0] if rows else None
    if row and str(row.get("status") or "") != "success":
        return None
    return row


def already_searched(db) -> set[str]:
    """The competitors a previous successful run covered (their window is 30 days)."""
    row = _last_successful_search(db)
    if not row:
        return set()
    return {name.strip() for name in str(row.get("source") or "").split("|") if name.strip()}


def window_for(name: str, searched: set[str]) -> str:
    """180 days for a competitor that was never searched, 30 days for every later run."""
    return SEARCH_LATER_PERIOD if name in searched else SEARCH_FIRST_PERIOD


def _log_search_run(db, *, run_id: str, names: list[str], keywords: int, stored: int,
                    cost: float, status: str, note: str | None = None) -> None:
    """Record the sweep in scraper_runs so the next run knows who was already searched."""
    now = datetime.now(timezone.utc).isoformat()
    try:
        db.table("scraper_runs").insert({
            "id": run_id,
            "platform": RUN_PLATFORM,
            "run_type": RUN_TYPE,
            "source": "|".join(names),
            "posts_added": int(stored),
            "status": status,
            "error_msg": note,
            "started_at": now,
            "finished_at": now,
        }).execute()
    except Exception as exc:  # the ads must never be lost because the history row failed
        logger.warning("TikTok search run row skipped: %s", type(exc).__name__)


def search_sweep(*, db=None, max_items: int | None = None, budget_usd: float | None = None,
                 fetch=None, insert_only: bool = False) -> dict:
    """The automatic brand search: one batched run per competitor, keep only matches.

    ``fetch`` is injectable for tests (``fetch(run_input) -> (items, info)``).
    """
    from db.client import get_db

    db = db or get_db()
    max_items = int(max_items if max_items is not None else search_max_items())
    budget = float(SWEEP_BUDGET_USD if budget_usd is None else budget_usd)
    competitors = _load_competitors(db)
    active = [row for row in competitors if row.get("active", True)]
    plan = search_plan(active or competitors)
    searched = already_searched(db)
    run = fetch or run_actor
    now = datetime.now(timezone.utc).isoformat()
    capture_id = str(uuid.uuid4())
    run_id = str(uuid.uuid4())
    price = estimated_run_cost(max_items)
    cost = 0.0
    runs = 0
    keywords_total = 0
    seen = 0
    kept: list[dict] = []
    searched_now: list[str] = []
    not_searched: list[str] = []

    for index, entry in enumerate(plan):
        # The ceiling is checked against the PUBLISHED price of the NEXT run, so the sweep
        # can never cross it; whatever is left over is named in the status.
        if cost + price > budget:
            not_searched = [later["name"] for later in plan[index:]]
            break
        period = window_for(entry["name"], searched)
        run_input = search_input(entry["keywords"], period=period, max_items=max_items)
        try:
            items, info = run(run_input)
        except Exception as exc:
            logger.warning("TikTok brand search failed for %s: %s", entry["name"], type(exc).__name__)
            not_searched.append(entry["name"])
            continue
        runs += 1
        keywords_total += len(entry["keywords"])
        cost += float(info.get("cost_usd") or 0.0)
        seen += len(items or [])
        # Matching stays global: an ad that belongs to another competitor still belongs to it.
        kept.extend(keep_matches(items or [], competitors))
        searched_now.append(entry["name"])

    stored = store_ads(db, kept, capture_id=capture_id, now=now, insert_only=insert_only)
    per_competitor = _per_competitor(kept)
    note = None
    if not_searched:
        note = "not searched: " + ", ".join(not_searched)
    _log_search_run(
        db,
        run_id=run_id,
        names=searched_now,
        keywords=keywords_total,
        stored=stored,
        cost=cost,
        status="success" if searched_now else "error",
        note=note,
    )
    status = {
        "source": SOURCE_LABEL,
        "mode": "brand_search",
        "runs": runs,
        "keywords": keywords_total,
        "ads_seen": seen,
        "matched": len(kept),
        "stored": stored,
        "competitors_with_ads": len(per_competitor),
        "cost_usd": round(cost, 4),
        "stopped_early": bool(not_searched),
        "not_searched": not_searched,
        "windows": {entry["name"]: window_for(entry["name"], searched) for entry in plan},
        "keywords_by_competitor": keyword_report(plan),
        "per_competitor": per_competitor,
    }
    logger.info(
        "TikTok brand search done: %s",
        json.dumps({k: v for k, v in status.items() if k not in ("per_competitor", "keywords_by_competitor")}),
    )
    return status



def sweep(*, db=None, max_items: int = MAX_ITEMS_PER_RUN, budget_usd: float = SWEEP_BUDGET_USD,
          fetch=None, insert_only: bool = False) -> dict:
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

    stored = store_ads(db, kept, capture_id=capture_id, now=now, insert_only=insert_only)
    status = {
        "source": WIDE_SOURCE_LABEL,
        "mode": "wide",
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


def sweep_for_check(db=None, *, max_items: int | None = None, fetch=None, insert_only: bool = False) -> dict:
    """The Check-progress step: the brand search, plus the wide sweep only when switched on."""
    if (os.getenv("TIKTOK_ADS_ENABLED") or "").strip() != "1":
        return {
            "source": SOURCE_LABEL,
            "mode": "brand_search",
            "runs": 0,
            "keywords": 0,
            "matched": 0,
            "stored": 0,
            "competitors_with_ads": 0,
            "cost_usd": 0.0,
            "skipped": "TIKTOK_ADS_ENABLED is not 1",
        }
    status = search_sweep(db=db, max_items=max_items, fetch=fetch, insert_only=insert_only)
    if wide_sweep_enabled():
        try:
            status["wide"] = sweep(db=db, max_items=MAX_ITEMS_PER_RUN, fetch=fetch, insert_only=insert_only)
        except Exception as exc:  # a wide-sweep failure never loses the brand search
            status["wide"] = {"source": WIDE_SOURCE_LABEL, "error": type(exc).__name__}
    return status


def status_line(status: dict) -> str:
    """One honest line per source for the check result."""
    label = status.get("source") or SOURCE_LABEL
    if status.get("skipped"):
        return f"{label}: skipped ({status['skipped']})"
    if status.get("error"):
        return f"{label}: error ({status['error']})"
    if status.get("mode") == "brand_search":
        line = (
            f"{label}: {status.get('keywords', 0)} keywords, "
            f"{status.get('competitors_with_ads', 0)} competitors with ads, "
            f"${float(status.get('cost_usd') or 0):.2f} spent"
        )
    else:
        line = f"{label}: {status.get('runs', 0)} runs, {status.get('matched', 0)} matched"
    if status.get("not_searched"):
        line += f" ({len(status['not_searched'])} not searched: {', '.join(status['not_searched'])})"
    if status.get("wide"):
        line += f"; {status_line(status['wide'])}"
    return line


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m competitors.tiktok_ads")
    parser.add_argument("--sweep", action="store_true", help="Run one live brand search")
    parser.add_argument("--wide", action="store_true", help="Run the old three-list ranked sweep")
    parser.add_argument("--dry-run", action="store_true", help="Print the plan; calls no actor")
    parser.add_argument("--insert-only", action="store_true", help="Never update an existing ad row")
    args = parser.parse_args(argv)

    if args.dry_run or not args.sweep:
        price = estimated_run_cost(search_max_items())
        plan: list[dict] = []
        searched: set[str] = set()
        try:
            from db.client import get_db

            db = get_db()
            plan = search_plan(_load_competitors(db))
            searched = already_searched(db)
        except Exception as exc:  # a dry run must still print the wide plan
            print(f"[PLAN] competitors unavailable ({type(exc).__name__})")
        for entry in plan:
            print(
                f"[PLAN] {entry['name']}: {', '.join(entry['keywords'])} "
                f"(period {window_for(entry['name'], searched)})"
            )
        total_keywords = sum(len(entry["keywords"]) for entry in plan)
        print(
            f"[PLAN] {len(plan)} competitors, {total_keywords} keywords, "
            f"${price:.4f} per run, budget ceiling ${SWEEP_BUDGET_USD:.2f}"
        )
        print(
            "[PLAN] wide sweep:",
            "on (TIKTOK_ADS_WIDE_SWEEP=1)" if wide_sweep_enabled() else "off (TIKTOK_ADS_WIDE_SWEEP)",
        )
        if args.wide:
            for run_input in sweep_inputs():
                print("[PLAN]", json.dumps(run_input, ensure_ascii=False))
        return 0

    if args.wide:
        print(json.dumps(sweep(insert_only=args.insert_only), indent=2, ensure_ascii=False))
        return 0
    status = search_sweep(insert_only=args.insert_only)
    print(json.dumps(status, indent=2, ensure_ascii=False))
    print(status_line(status))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())


