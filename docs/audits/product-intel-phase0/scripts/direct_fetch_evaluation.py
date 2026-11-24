"""Condition #5 — evaluate a DIRECT polite /products.json fetch instead of paying an actor.

The question: for Shopify stores where ``/products.json`` is allowed by robots.txt and
returns 200, we can read the whole catalogue ourselves at 1 request/second for **$0.00**.
An actor would then only be needed for WooCommerce stores and for stores that block us.

This script does NOT implement that pipeline and does NOT run it. It only assembles the
evidence from measurements already taken in Steps A2 (platform probe, ground-truth
collection, catalogue metadata), so the report can judge feasibility on facts.

It answers, per store:
  * is it Shopify, and does robots permit /products.json?
  * what did /products.json actually return (200 with N products, or 403)?
  * how many requests would a full read take, and how long at 1 req/s?
  * does the public JSON carry the fields the product needs (barcode? availability?
    variants? currency?) - measured from the catalogues already saved.

Run:
    python scripts/direct_fetch_evaluation.py [--out data/direct_fetch_evaluation.json]
"""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
RAW_ROOT = Path(r"E:\product-intel-phase0-raw")
DATA = AUDIT_ROOT / "data"

# Shopify's public catalogue endpoint pages at 250 products per request.
PAGE_SIZE = 250
SECONDS_PER_REQUEST = 1.2   # the politeness interval used throughout Phase 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Evaluate a direct /products.json fetch")
    parser.add_argument(
        "--out", default=str(DATA / "direct_fetch_evaluation.json")
    )
    args = parser.parse_args(argv)

    probe = json.loads((DATA / "platform_probe.json").read_text(encoding="utf-8"))
    truth = json.loads((DATA / "catalogue_ground_truth.json").read_text(encoding="utf-8"))

    saved = {}
    for entry in truth.get("stores", []):
        saved[entry["domain"]] = entry

    stores = []
    for entry in probe["domains"]:
        domain = entry["domain"]
        platform = entry.get("platform")
        sj = entry.get("shopify_json") or {}
        sitemap = (entry.get("sitemap") or {}).get("product_url_count")

        products = sj.get("products")
        status = sj.get("status")
        endpoint_blocked = bool(sj.get("endpoint_blocked"))

        if platform != "shopify":
            verdict = {
                "route": "apify",
                "reason": f"not Shopify ({platform}); no /products.json to read",
            }
        elif endpoint_blocked or status == 403:
            verdict = {
                "route": "apify",
                "reason": (
                    "/products.json returns 403 while robots.txt permits it; the "
                    "storefront refuses the feed, so an actor is the only route"
                ),
            }
        elif products is not None:
            pages = max(1, -(-int(products) // PAGE_SIZE))
            verdict = {
                "route": "direct",
                "reason": f"/products.json returned {products} products for free",
                "requests": pages,
                "seconds_at_1_2s": round(pages * SECONDS_PER_REQUEST, 1),
            }
        else:
            verdict = {
                "route": "undetermined",
                "reason": f"no /products.json result recorded (status={status})",
            }

        stores.append({
            "domain": domain,
            "platform": platform,
            "robots_permits_products_json": sj.get("allowed_by_robots"),
            "products_json_status": status,
            "products_json_count": products,
            "sitemap_count": sitemap,
            "verdict": verdict,
        })

    # Field availability, measured from the catalogues already on disk. A direct fetch is
    # only a substitute for an actor if the JSON carries the fields the product needs.
    field_check = {}
    for domain in ("essentials.lk", "libertystore.lk", "naturalcosmeticslk.com"):
        path = RAW_ROOT / domain / "products.json"
        if not path.exists():
            continue
        products = json.loads(path.read_text(encoding="utf-8"))
        if not products:
            continue
        sample = products[0]
        variant = (sample.get("variants") or [{}])[0]
        variant_keys = set(variant.keys())
        field_check[domain] = {
            "products_sampled": len(products),
            "has_title": "title" in sample,
            "has_vendor": "vendor" in sample,
            "has_product_type": "product_type" in sample,
            "has_tags": "tags" in sample,
            "has_body_html": "body_html" in sample,
            "has_variants": bool(sample.get("variants")),
            "variant_has_price": "price" in variant_keys,
            "variant_has_compare_at": "compare_at_price" in variant_keys,
            "variant_has_available": "available" in variant_keys,
            "variant_has_sku": "sku" in variant_keys,
            "variant_has_barcode_key": "barcode" in variant_keys,
            "variant_has_weight": "grams" in variant_keys or "weight" in variant_keys,
            "has_currency": "currency" in sample,
            "has_rating": "rating" in sample or "reviews" in sample,
        }

    direct = [s for s in stores if s["verdict"]["route"] == "direct"]
    apify = [s for s in stores if s["verdict"]["route"] == "apify"]
    total_requests = sum(s["verdict"].get("requests", 0) for s in direct)
    total_seconds = sum(s["verdict"].get("seconds_at_1_2s", 0) for s in direct)
    apify_products = sum(
        (s["products_json_count"] or s["sitemap_count"] or 0) for s in apify
    )

    output = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "question": (
            "Could Shopify stores be read directly from the public /products.json at "
            "1 req/s, with Apify used only for WooCommerce and blocked stores?"
        ),
        "note": (
            "EVALUATION ONLY. Nothing was implemented and no extra request was made "
            "beyond the free platform detection already done in Step A2."
        ),
        "price_compared": {
            "direct_fetch_usd": "0.00",
            "topapi_per_product_usd": "0.00045",
        },
        "stores": stores,
        "totals": {
            "stores": len(stores),
            "direct_route": len(direct),
            "apify_route": len(apify),
            "undetermined": len(stores) - len(direct) - len(apify),
            "direct_requests": total_requests,
            "direct_seconds": total_seconds,
            "direct_minutes": round(total_seconds / 60, 1),
            "products_that_would_need_apify": apify_products,
            "apify_cost_for_those_products_usd": round(apify_products * 0.00045, 4),
            "apify_cost_if_all_used_usd": round(16610 * 0.00045, 2),
        },
        "field_availability": field_check,
        "constraints": [
            "1 request per second per domain, robots.txt obeyed, hard stop on 403/429.",
            "Shopify /products.json does NOT expose a 'barcode' key, so a GTIN must still "
            "come from the SKU field (54% of variants carry a valid GS1 number there).",
            "The Sinhala locale mirror doubles any naive count; the reader must dedupe "
            "product handles exactly as the probe does.",
            "Prices in the feed are strings and currency is not always present, so a "
            "currency must be taken from the store, not assumed.",
            "Our own store (cosmetics.lk) answers 403, so it still needs the actor or a "
            "JSON-LD fetcher.",
        ],
    }

    destination = Path(args.out)
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")

    print("Direct /products.json evaluation (measurement only, nothing implemented)")
    print("=" * 84)
    print(f"{'domain':26} {'platform':18} {'json':>6} {'route':13} reason")
    for store in stores:
        print(
            f"{store['domain']:26} {str(store['platform']):18} "
            f"{str(store['products_json_count'] if store['products_json_count'] is not None else store['products_json_status']):>6} "
            f"{store['verdict']['route']:13} {store['verdict']['reason'][:40]}"
        )
    print()
    totals = output["totals"]
    print(f"direct route      : {totals['direct_route']} of {totals['stores']} stores")
    print(f"apify needed      : {totals['apify_route']} stores")
    print(f"direct requests   : {totals['direct_requests']} "
          f"(~{totals['direct_minutes']} min at 1.2 s apart)")
    print(f"products needing apify: {totals['products_that_would_need_apify']} "
          f"= ${totals['apify_cost_for_those_products_usd']}")
    print(f"if EVERY store used topapi instead: ${totals['apify_cost_if_all_used_usd']}")
    print()
    print("field availability in the public JSON (the catch):")
    for domain, fields in field_check.items():
        print(f"  {domain:24} variants={fields['has_variants']} "
              f"price={fields['variant_has_price']} available={fields['variant_has_available']} "
              f"sku={fields['variant_has_sku']} barcode={fields['variant_has_barcode_key']} "
              f"currency={fields['has_currency']} rating={fields['has_rating']}")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
