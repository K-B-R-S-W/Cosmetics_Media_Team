"""Step B4b — the CURRENT pricing of each shortlisted actor, as structured numbers.

Reads only. The actor record carries a history of ``pricingInfos``; only the newest
entry (the one in force today) matters for the Phase 0 budget. This script picks the
entry with the latest ``startedAt`` and writes the exact billing events and unit
prices, so the cost model in the report is arithmetic on verified numbers rather than
a claim copied from a Store page.

Run:
    python scripts/actor_pricing.py [--out data/actor_pricing.json]
"""

from __future__ import annotations

import argparse
import json
import os
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
BACKEND = AUDIT_ROOT.parents[2] / "cosmetics-video-qc" / "backend"
API = "https://api.apify.com/v2"

SHORTLIST = (
    "apify/e-commerce-scraping-tool",
    "owlabee/ecommerce-scraper",
    "topapi/ecommerce-product-scraper",
    "subimpact/shopify-store-products",
    "digital_influx/product-data",
)


def _token() -> str:
    from dotenv import load_dotenv

    load_dotenv(BACKEND / ".env")
    token = (os.getenv("APIFY_API_TOKEN_PRODUCT_INTEL_1") or "").strip()
    if not token:
        raise SystemExit("APIFY_API_TOKEN_PRODUCT_INTEL_1 is not set in backend/.env")
    return token


def _get(path: str, token: str) -> dict | None:
    request = urllib.request.Request(
        f"{API}{path}",
        headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=40) as response:
            return json.loads(response.read().decode("utf-8", "replace"))
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError, ValueError) as exc:
        # The token is never in an exception string for these calls, but redact anyway.
        print(f"  error reading {path}: {type(exc).__name__}")
        return None


def _price(value) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def current_pricing(record: dict) -> dict:
    """The pricing entry in force today, with its billing events priced out."""
    infos = [info for info in (record.get("pricingInfos") or []) if isinstance(info, dict)]
    if not infos:
        return {"pricing_model": None, "events": {}, "note": "no pricingInfos on the record"}
    latest = max(infos, key=lambda info: str(info.get("startedAt") or ""))
    events = {}
    per_event = ((latest.get("pricingPerEvent") or {}).get("actorChargeEvents")) or {}
    for name, event in per_event.items():
        if not isinstance(event, dict):
            continue
        events[name] = {
            "title": event.get("eventTitle"),
            "price_usd": _price(event.get("eventPriceUsd")),
            "is_primary": event.get("isPrimaryEvent"),
        }
    primary = next((name for name, event in events.items() if event["is_primary"]), None)
    return {
        "pricing_model": latest.get("pricingModel"),
        "pricing_in_force_since": latest.get("startedAt"),
        "minimal_max_total_charge_usd": latest.get("minimalMaxTotalChargeUsd"),
        "events": events,
        "primary_event": primary,
        "primary_event_price_usd": events.get(primary, {}).get("price_usd") if primary else None,
        "event_count": len(events),
        "pricing_history_entries": len(infos),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Current actor pricing (read-only)")
    parser.add_argument(
        "--out", default=str(AUDIT_ROOT / "data" / "actor_pricing.json")
    )
    args = parser.parse_args(argv)

    token = _token()
    result = {"read_at": datetime.now(timezone.utc).isoformat(), "actors": []}

    for actor in SHORTLIST:
        slug = actor.replace("/", "~", 1)
        payload = _get(f"/acts/{slug}", token)
        record = (payload or {}).get("data") or {}
        entry = {
            "actor": actor,
            "title": record.get("title"),
            "username": record.get("username"),
            "is_deprecated": record.get("isDeprecated"),
            "modified_at": record.get("modifiedAt"),
            "stats": record.get("stats"),
            "default_run_options": record.get("defaultRunOptions"),
        }
        entry.update(current_pricing(record))
        result["actors"].append(entry)
        primary = entry.get("primary_event")
        price = entry.get("primary_event_price_usd")
        print(f"{actor:40} {str(entry.get('pricing_model')):14} primary={primary} ${price}")

    destination = Path(args.out)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
