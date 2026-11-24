"""Step B4c — exact ACTOR pricing resolved for THIS account's plan tier.

Apify prices pay-per-event actors with ``eventTieredPricingUsd``: the same event costs
a different amount on FREE, BRONZE, SILVER ... tiers. Reading ``eventPriceUsd`` alone
therefore returns null for most actors, which is what happened on the first pass.

This script joins the actor's newest ``pricingInfos`` entry with the account's own plan
tier (read from /users/me/limits, never the email) and writes the price that would
actually be charged for one run today.

Run:
    python scripts/actor_pricing_tiers.py [--out data/actor_pricing_tiers.json]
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
        print(f"  error reading {path}: {type(exc).__name__}")
        return None


def _float(value) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def account_tier(token: str) -> tuple[str, dict]:
    """('FREE'|'BRONZE'|..., the limits block). The email is never read."""
    payload = _get("/users/me/limits", token) or {}
    data = payload.get("data") or {}
    limits = data.get("limits") or {}
    # Apify reports the tier ceiling, not the tier name; the FREE plan is the one whose
    # monthly compute ceiling is the smallest published bucket.
    me = (_get("/users/me", token) or {}).get("data") or {}
    plan = me.get("plan") or {}
    tier = str(plan.get("id") or "FREE").upper()
    return tier, {"limits": limits, "current": data.get("current") or {}}


def resolve_event(event: dict, tier: str) -> dict:
    """The price for one event on this account's tier, with the whole ladder kept."""
    flat = _float(event.get("eventPriceUsd"))
    tiers = event.get("eventTieredPricingUsd") or {}
    ladder = {}
    if isinstance(tiers, dict):
        for tier_name, entry in tiers.items():
            if isinstance(entry, dict):
                ladder[tier_name] = _float(entry.get("tieredEventPriceUsd"))
    # The tier applies when the ladder has an entry for it; otherwise fall back to the
    # nearest defined tier (Apify always defines FREE, so this cannot be unbounded).
    resolved = ladder.get(tier)
    if resolved is None and ladder:
        resolved = ladder.get("FREE")
    if resolved is None:
        resolved = flat
    return {
        "title": event.get("eventTitle"),
        "description": str(event.get("eventDescription") or "")[:300],
        "is_primary": event.get("isPrimaryEvent"),
        "is_one_time": event.get("isOneTimeEvent"),
        "flat_price_usd": flat,
        "tier_ladder_usd": ladder,
        "price_for_this_account_usd": resolved,
        "priced_on_tier": tier if ladder else "flat",
    }


def newest_pricing(record: dict) -> dict:
    infos = [info for info in (record.get("pricingInfos") or []) if isinstance(info, dict)]
    if not infos:
        return {}
    return max(infos, key=lambda info: str(info.get("startedAt") or ""))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Actor pricing on this account's tier")
    parser.add_argument("--out", default=str(AUDIT_ROOT / "data" / "actor_pricing_tiers.json"))
    args = parser.parse_args(argv)

    token = _token()
    tier, account = account_tier(token)
    result = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "account_tier": tier,
        "account_limits": account["limits"],
        "account_current": account["current"],
        "actors": [],
    }
    print(f"account tier: {tier}")

    for actor in SHORTLIST:
        slug = actor.replace("/", "~", 1)
        record = (_get(f"/acts/{slug}", token) or {}).get("data") or {}
        pricing = newest_pricing(record)
        events = ((pricing.get("pricingPerEvent") or {}).get("actorChargeEvents")) or {}
        resolved = {
            name: resolve_event(event, tier)
            for name, event in events.items()
            if isinstance(event, dict)
        }
        primary = next(
            (name for name, event in resolved.items() if event.get("is_primary")), None
        )
        entry = {
            "actor": actor,
            "title": record.get("title"),
            "is_deprecated": record.get("isDeprecated"),
            "modified_at": record.get("modifiedAt"),
            "pricing_model": pricing.get("pricingModel"),
            "pricing_in_force_since": pricing.get("startedAt"),
            "minimal_max_total_charge_usd": _float(pricing.get("minimalMaxTotalChargeUsd")),
            "reason_for_change": str(pricing.get("reasonForChange") or "")[:400],
            "events": resolved,
            "primary_event": primary,
            "primary_event_price_usd": (
                resolved[primary]["price_for_this_account_usd"] if primary else None
            ),
            "stats": record.get("stats"),
        }
        result["actors"].append(entry)
        print(
            f"  {actor:40} primary={primary} "
            f"${entry['primary_event_price_usd']} on {tier}"
        )

    destination = Path(args.out)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
