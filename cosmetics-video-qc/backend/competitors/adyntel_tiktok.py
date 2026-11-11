"""competitors/adyntel_tiktok.py — a brand's TikTok Spark ads via Adyntel (P5 STEP 3b).

Adyntel resolves a company DOMAIN to the brand's TikTok account and returns that account's
``is_ad`` videos. From the T1 test: 1 credit per call (2 with influencers, which we never
ask for), a 204 means "domain not resolved OR no ads" and those two cases cannot be told
apart, and the key/email are charged even on a 204.

So this module:
  * only runs when ADYNTEL_API_KEY and ADYNTEL_EMAIL are set AND ADYNTEL_ENABLED=1;
  * tries the competitor's website_domain first, then each alternate, and stops at the
    first domain that resolves;
  * records a 204 as "not resolved or no ads" (never as "no ads");
  * stops at ADYNTEL_MAX_CREDITS_PER_CHECK (default 20) and says so;
  * never stores the API key, the account email or a request body anywhere.

    python -m competitors.adyntel_tiktok --run        # live (1 credit per competitor tried)
    python -m competitors.adyntel_tiktok --dry-run    # list the domains, spend nothing
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv

from competitors.domains import competitor_domains

logger = logging.getLogger("competitors.adyntel_tiktok")

_backend_root = Path(__file__).resolve().parent.parent
_env_file = _backend_root / ".env"
if _env_file.exists():
    load_dotenv(_env_file)

ENDPOINT = "https://api.adyntel.com/tiktok"
SOURCE = "tiktok_spark"
DEFAULT_MAX_CREDITS = 20
NOT_RESOLVED = "not resolved or no ads"


def enabled() -> bool:
    """The feature flag AND both credentials; a missing piece is reported, never guessed."""
    return bool(
        (os.getenv("ADYNTEL_API_KEY") or "").strip()
        and (os.getenv("ADYNTEL_EMAIL") or "").strip()
        and (os.getenv("ADYNTEL_ENABLED") or "").strip() == "1"
    )


def max_credits() -> int:
    try:
        return max(1, int(os.getenv("ADYNTEL_MAX_CREDITS_PER_CHECK", str(DEFAULT_MAX_CREDITS))))
    except (TypeError, ValueError):
        return DEFAULT_MAX_CREDITS


def call(domain: str, *, post=None, influencer_ads: bool = False) -> tuple[int, dict | None]:
    """One Adyntel call. Returns (http status, payload). The body is never written down."""
    if post is None:
        import requests

        post = lambda url, body: requests.post(url, json=body, timeout=300)  # noqa: E731
    body = {
        "api_key": (os.getenv("ADYNTEL_API_KEY") or "").strip(),
        "email": (os.getenv("ADYNTEL_EMAIL") or "").strip(),
        "company_domain": domain,
    }
    if influencer_ads:
        body["influencer_ads"] = True
    response = post(ENDPOINT, body)
    status = getattr(response, "status_code", 0)
    if status == 204:
        return status, None
    try:
        payload = response.json()
    except Exception:
        payload = None
    return status, payload


def spark_ads(payload: dict | None) -> list[dict]:
    """Only the ``is_ad`` videos of a resolved account."""
    if not isinstance(payload, dict):
        return []
    return [ad for ad in (payload.get("brand_ads") or []) if ad.get("is_ad")]


def normalize_spark_ad(ad: dict, competitor_name: str, handle: str | None) -> dict:
    """The ad row ``_upsert_ad`` stores for one Spark (boosted organic) video."""
    stats = ad.get("stats") or {}
    posted = ad.get("posted_at")
    start_date = None
    if isinstance(posted, (int, float)) and posted > 0:
        start_date = datetime.fromtimestamp(posted, timezone.utc).date().isoformat()
    metrics = {
        "likes": stats.get("digg_count"),
        "comments": stats.get("comment_count"),
        "shares": stats.get("share_count"),
        "views": stats.get("play_count"),
        "saves": stats.get("collect_count"),
        "downloads": stats.get("download_count"),
        "region": ad.get("region"),
        "music": (ad.get("music") or {}).get("title"),
        "match_method": f"Adyntel resolved {handle}" if handle else "Adyntel resolved the domain",
        "tiktok_ad_id": str(ad.get("aweme_id") or ""),
        "is_spark": True,
    }
    return {
        "ad_archive_id": str(ad.get("aweme_id") or ""),
        "source": SOURCE,
        "ad_text": (ad.get("desc") or "")[:1000] or None,
        "ad_format": "video",
        "cta_text": None,
        "publisher_platforms": ["tiktok"],
        "is_active": True,
        "start_date": start_date,
        "end_date": None,
        # Adyntel returns no spend/reach/impression for a Spark ad: nothing is invented.
        "reach_estimate": None,
        "spend_range": None,
        "budget_tier": None,
        "country_captured": ad.get("region"),
        "creative_urls": [],
        "ad_detail_url": ad.get("url"),
        "metrics": metrics,
        "raw_json": ad,
        "competitor_name": competitor_name,
    }


def _competitors_with_domains(db) -> list[dict]:
    """One record per brand that has a website domain (the only input Adyntel accepts)."""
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
        brand = brands.setdefault(name, {"name": name, "tiktok_handle": None,
                                        "website_domain": None, "alternate_domains": []})
        if str(row.get("platform") or "").lower() == "tiktok":
            brand["tiktok_handle"] = row.get("profile_url") or row.get("handle")
        if row.get("website_domain") and not brand["website_domain"]:
            brand["website_domain"] = row.get("website_domain")
        if row.get("alternate_domains") and not brand["alternate_domains"]:
            brand["alternate_domains"] = row.get("alternate_domains")
    return [brand for brand in brands.values() if competitor_domains(brand)]


def run(*, db=None, post=None, budget: int | None = None, fetch=None, insert_only: bool = False) -> dict:
    """One pass over the competitors that have a domain, capped by credits.

    ``post`` is injectable for tests (``post(url, body) -> response-like``).
    """
    from db.client import get_db

    if not enabled():
        return {
            "source": "Adyntel",
            "skipped": "ADYNTEL_ENABLED is not 1 or a credential is missing",
            "credits": 0,
            "resolved": 0,
            "not_resolved": 0,
            "matched": 0,
            "stored": 0,
        }

    db = db or get_db()
    limit = budget if budget is not None else max_credits()
    capture_id = str(uuid.uuid4())
    now = datetime.now(timezone.utc).isoformat()
    credits = 0
    resolved = 0
    not_resolved = 0
    kept: list[dict] = []
    stored = 0
    stopped_early = False
    from competitors.tiktok_ads import store_ads

    for brand in _competitors_with_domains(db):
        handle = brand.get("tiktok_handle")
        for domain in competitor_domains(brand):
            if credits >= limit:
                stopped_early = True
                break
            status, payload = (fetch or call)(domain, post=post)
            credits += 1
            if status == 204 or not payload:
                not_resolved += 1
                continue
            resolved += 1
            brand_kept = [normalize_spark_ad(ad, brand["name"], handle) for ad in spark_ads(payload)]
            kept.extend(brand_kept)
            # P34: save each competitor as soon as it resolves, so a killed run keeps its
            # paid rows. Printing progress makes the detached run observable.
            if brand_kept:
                stored += store_ads(db, brand_kept, capture_id=capture_id, now=now, insert_only=insert_only)
                print(f"[OK] {brand['name']}: {len(brand_kept)} ads stored (credits {credits})", flush=True)
            else:
                print(f"[OK] {brand['name']}: 0 ads (credits {credits})", flush=True)
            break  # a resolved domain is enough for this brand
        if stopped_early:
            break
    return {
        "source": "Adyntel",
        "credits": credits,
        "resolved": resolved,
        "not_resolved": not_resolved,
        "matched": len(kept),
        "stored": stored,
        "stopped_early": stopped_early,
        "budget": limit,
        "per_competitor": _per_competitor(kept),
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


def status_line(status: dict) -> str:
    """One honest line for the check result."""
    if status.get("skipped"):
        return f"Adyntel: skipped ({status['skipped']})"
    return (
        f"Adyntel: {status.get('resolved', 0)} resolved, "
        f"{status.get('not_resolved', 0)} {NOT_RESOLVED}, "
        f"{status.get('credits', 0)} credits"
    )


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m competitors.adyntel_tiktok")
    parser.add_argument("--run", action="store_true", help="Make the live calls (credits are spent)")
    parser.add_argument("--dry-run", action="store_true", help="List the domains; spend nothing")
    parser.add_argument("--budget", type=int, default=None, help="Credit cap for this run")
    parser.add_argument("--insert-only", action="store_true", help="Never update an existing ad row")
    args = parser.parse_args(argv)

    from db.client import get_db

    db = get_db()
    if args.dry_run or not args.run:
        print(f"[PLAN] enabled: {enabled()} (ADYNTEL_ENABLED, ADYNTEL_API_KEY, ADYNTEL_EMAIL)")
        print(f"[PLAN] credit cap per run: {max_credits()}")
        for brand in _competitors_with_domains(db):
            print(f"[PLAN] {brand['name']}: {', '.join(competitor_domains(brand))}")
        return 0

    status = run(db=db, budget=args.budget, insert_only=args.insert_only)
    print(json.dumps(status, indent=2, ensure_ascii=False))
    print(status_line(status))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

