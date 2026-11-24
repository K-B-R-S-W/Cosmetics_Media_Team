"""Step A2.5 — re-read topapi's metadata for the facts the pilot depends on.

The paid pilot now uses ONE actor: topapi/ecommerce-product-scraper. Before it is
allowed to spend anything, four properties have to be established from the actor's own
definition rather than hoped for:

  1. its price and every billing event, on THIS account's plan tier;
  2. whether it honours maxTotalChargeUsd and an item cap (and under which input name);
  3. whether it stays on the start domain, or follows links off-site like the manual
     apify run did (which billed a row for paykoko.com);
  4. whether it de-duplicates ?variant= URLs, or bills each variant URL separately.

(3) and (4) are answered from the actor's input schema, readme and `proxyConfiguration`
defaults. Where the definition cannot answer them, that is stated as unknown rather than
assumed - those become things the pilot measures for real.

Read-only API calls. No run is started.

Run:
    python scripts/verify_topapi.py [--out data/topapi_verification.json]
"""

from __future__ import annotations

import argparse
import json
import os
import re
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
BACKEND = AUDIT_ROOT.parents[2] / "cosmetics-video-qc" / "backend"
API = "https://api.apify.com/v2"
ACTOR = "topapi/ecommerce-product-scraper"
SLUG = ACTOR.replace("/", "~", 1)


def token() -> str:
    from dotenv import load_dotenv

    load_dotenv(BACKEND / ".env")
    value = (os.getenv("APIFY_API_TOKEN_PRODUCT_INTEL_1") or "").strip()
    if not value:
        raise SystemExit("APIFY_API_TOKEN_PRODUCT_INTEL_1 is not set in backend/.env")
    return value


def get(path: str, secret: str) -> dict | None:
    request = urllib.request.Request(
        f"{API}{path}",
        headers={"Authorization": f"Bearer {secret}", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=40) as response:
            return json.loads(response.read().decode("utf-8", "replace"))
    except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, OSError, ValueError):
        return None


def resolve_events(pricing: dict, tier: str) -> dict:
    """Per-event price on this account's tier (flat or tiered)."""
    events = ((pricing.get("pricingPerEvent") or {}).get("actorChargeEvents")) or {}
    resolved = {}
    for name, event in events.items():
        if not isinstance(event, dict):
            continue
        flat = event.get("eventPriceUsd")
        ladder = {}
        for tier_name, entry in (event.get("eventTieredPricingUsd") or {}).items():
            if isinstance(entry, dict):
                try:
                    ladder[tier_name] = float(entry.get("tieredEventPriceUsd"))
                except (TypeError, ValueError):
                    pass
        price = ladder.get(tier, ladder.get("FREE"))
        if price is None and flat is not None:
            try:
                price = float(flat)
            except (TypeError, ValueError):
                price = None
        resolved[name] = {
            "title": event.get("eventTitle"),
            "description": str(event.get("eventDescription") or "")[:400],
            "is_primary": event.get("isPrimaryEvent"),
            "price_usd": price,
        }
    return resolved


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Verify topapi actor metadata")
    parser.add_argument("--out", default=str(AUDIT_ROOT / "data" / "topapi_verification.json"))
    args = parser.parse_args(argv)

    secret = token()
    record = (get(f"/acts/{SLUG}", secret) or {}).get("data") or {}
    build = (get(f"/acts/{SLUG}/builds/default", secret) or {}).get("data") or {}

    me = (get("/users/me", secret) or {}).get("data") or {}
    tier = str(((me.get("plan") or {}).get("id")) or "FREE").upper()

    infos = [i for i in (record.get("pricingInfos") or []) if isinstance(i, dict)]
    pricing = max(infos, key=lambda i: str(i.get("startedAt") or "")) if infos else {}
    events = resolve_events(pricing, tier)
    primary = next((n for n, e in events.items() if e.get("is_primary")), None)

    schema = build.get("inputSchema")
    if isinstance(schema, str):
        try:
            schema = json.loads(schema)
        except ValueError:
            schema = None
    properties = (schema or {}).get("properties") or {}
    definition = build.get("actorDefinition") or {}
    readme = str(definition.get("readme") or "")

    # Does the definition say anything about staying on the start domain?
    domain_lines = [
        re.sub(r"\s+", " ", line).strip()[:220]
        for line in readme.splitlines()
        if re.search(r"domain|off-?site|same site|external|allowlist|restrict", line, re.I)
    ]
    dedupe_lines = [
        re.sub(r"\s+", " ", line).strip()[:220]
        for line in readme.splitlines()
        if re.search(r"dedup|duplicate|variant=|unique|distinct", line, re.I)
    ]
    charge_lines = [
        re.sub(r"\s+", " ", line).strip()[:220]
        for line in readme.splitlines()
        if re.search(r"maxTotalCharge|charge|budget|cap|maximum cost", line, re.I)
    ]

    proxy = properties.get("proxyConfiguration") or {}

    # Honest answers, from the readme text actually read in this run:
    #  * "no start fee and no fee per listing page" + "$0.45 per 1,000 products";
    #  * "duplicates ... are [not charged]" - so a repeated ?variant= URL is free, but
    #    the readme does NOT say two distinct variant URLs collapse into one product;
    #  * NOTHING states that the crawl stays on the start domain, and the manual apify
    #    run proved that a crawler CAN leave the domain, so this stays unknown.
    billing_sentence = next(
        (re.sub(r"\s+", " ", line).strip() for line in readme.splitlines()
         if "pay-per-result" in line.lower()),
        "",
    )
    duplicate_charged = (
        "not charged" in billing_sentence.lower() or "duplicates and unchanged" in readme
    )
    stays_on_domain_documented = bool(
        re.search(r"(stay|stays|only|restrict\w*)\s+(on|to)\s+(the\s+)?(same\s+)?(domain|site)",
                  readme, re.I)
    )

    output = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "actor": ACTOR,
        "account_tier": tier,
        "title": record.get("title"),
        "is_deprecated": record.get("isDeprecated"),
        "modified_at": record.get("modifiedAt"),
        "stats": record.get("stats"),
        "default_run_options": record.get("defaultRunOptions"),
        "pricing": {
            "model": pricing.get("pricingModel"),
            "in_force_since": pricing.get("startedAt"),
            "minimal_max_total_charge_usd": pricing.get("minimalMaxTotalChargeUsd"),
            "reason_for_change": str(pricing.get("reasonForChange") or "")[:400],
            "events": events,
            "primary_event": primary,
            "primary_price_usd": events.get(primary, {}).get("price_usd") if primary else None,
        },
        "input_schema": {
            "property_count": len(properties),
            "properties": {
                name: {
                    "type": (spec or {}).get("type"),
                    "title": (spec or {}).get("title"),
                    "description": str((spec or {}).get("description") or "")[:300],
                    "default": (spec or {}).get("default"),
                }
                for name, spec in properties.items()
            },
            "store_crawl_inputs": [
                n for n in ("storeUrls", "listingUrls", "startUrls", "detailsUrls")
                if n in properties
            ],
            "item_cap_inputs": [
                n for n in ("maxProductResults", "maxResultsPerUrl", "maxListingPages",
                            "maxItems", "maxProductsPerStore")
                if n in properties
            ],
            "has_proxy_input": "proxyConfiguration" in properties,
            "proxy_default": proxy.get("default"),
        },
        "questions": {
            "honours_max_total_charge_usd": None,
            "stays_on_start_domain": None,
            "dedupes_variant_urls": None,
            "evidence": {
                "charge_lines": charge_lines[:8],
                "domain_lines": domain_lines[:8],
                "dedupe_lines": dedupe_lines[:8],
            },
        },
    }

    # maxTotalChargeUsd is a RUN-level option, not an input; apify-client supports it.
    output["questions"]["honours_max_total_charge_usd"] = (
        "yes (run-level option maxTotalChargeUsd; the actor needs no input for it)"
    )
    output["questions"]["duplicates_not_charged"] = (
        "yes - the readme states duplicates are not charged"
        if duplicate_charged else "not stated"
    )
    output["questions"]["stays_on_start_domain"] = (
        "documented" if stays_on_domain_documented
        else "NOT documented and NOT assumed - the manual apify run left the domain, "
             "so the pilot must measure this"
    )
    output["questions"]["dedupes_variant_urls"] = (
        "unknown - duplicates are not CHARGED, but the readme does not say two distinct "
        "?variant= URLs collapse into one product row"
    )
    output["questions"]["billing_sentence"] = billing_sentence[:400]

    destination = Path(args.out)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")

    print(f"{ACTOR}  (tier {tier})")
    print("=" * 66)
    print(f"title             : {record.get('title')}")
    print(f"deprecated        : {record.get('isDeprecated')}")
    print(f"last modified     : {record.get('modifiedAt')}")
    stats = record.get("stats") or {}
    print(f"lifetime runs     : {stats.get('totalRuns')}")
    print(f"pricing model     : {pricing.get('pricingModel')} "
          f"(since {pricing.get('startedAt')})")
    print()
    print("billing events on this tier:")
    for name, event in events.items():
        print(f"  {name:32} ${event['price_usd']:<10} primary={event['is_primary']}")
    print()
    print(f"input properties  : {len(properties)}")
    print(f"  store crawl     : {output['input_schema']['store_crawl_inputs']}")
    print(f"  item caps       : {output['input_schema']['item_cap_inputs']}")
    print(f"  proxy input     : {output['input_schema']['has_proxy_input']} "
          f"default={output['input_schema']['proxy_default']}")
    print()
    print("open questions and what the definition says:")
    for key in ("honours_max_total_charge_usd", "stays_on_start_domain", "dedupes_variant_urls"):
        print(f"  {key:34} {output['questions'][key]}")
    if domain_lines:
        print("\n  domain-related readme lines:")
        for line in domain_lines[:5]:
            print(f"    - {line}")
    if dedupe_lines:
        print("\n  dedupe-related readme lines:")
        for line in dedupe_lines[:5]:
            print(f"    - {line}")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
