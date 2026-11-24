"""Step A2.6 — full_store cost estimate per store, and the staging order.

Every number is arithmetic on facts this run established:
  * topapi's verified FREE-tier price: $0.00045 per product, NO start fee;
  * each store's real catalogue size, measured two independent ways where possible
    (Shopify /products.json, WooCommerce Store API, sitemap);
  * the duplicate factor measured on the manual run (44 rows for 21 useful products).

It also answers the question that decides whether one discovery pass is even affordable
under Run 16b's $5.00 cap: does the first discovery of all 17 stores fit?

Run:
    python scripts/cost_estimate.py [--out data/cost_estimate.json]
"""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
DATA = AUDIT_ROOT / "data"

PRICE_PER_PRODUCT = Decimal("0.00045")
ACCOUNT_CREDITS = Decimal("5.00")
MANUAL_SPENT = Decimal("0.292")
BRIEF_CAP = Decimal("15.00")
HARD_CEILING = Decimal("10.00")

# The duplicate factor measured on the manual apify run: it billed 44 rows to deliver 21
# useful products (21 ?variant= duplicates + 1 off-site + 1 non-product). topapi reads
# native store feeds and does not charge duplicates, so the factor is reported for both
# actors rather than applied blindly to topapi.
MANUAL_ROWS = 44
MANUAL_USEFUL = 21


def money(value: Decimal) -> Decimal:
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Full-store cost estimate")
    parser.add_argument("--out", default=str(DATA / "cost_estimate.json"))
    args = parser.parse_args(argv)

    probe = json.loads((DATA / "platform_probe.json").read_text(encoding="utf-8"))
    brands = json.loads((DATA / "brand_collections.json").read_text(encoding="utf-8"))
    brand_by_domain = {s["domain"]: s for s in brands["stores"]}

    rows = []
    for entry in probe["domains"]:
        domain = entry["domain"]
        sitemap = (entry.get("sitemap") or {}).get("product_url_count")
        shopify = (entry.get("shopify_json") or {}).get("products")
        woo = (entry.get("woocommerce_store_api") or {}).get("products")
        # Prefer the authoritative catalogue count; fall back to the sitemap.
        measured = shopify if shopify is not None else (woo if woo is not None else sitemap)
        source = (
            "/products.json" if shopify is not None
            else ("wc/store/v1/products" if woo is not None else "sitemap")
        )
        brand_info = brand_by_domain.get(domain) or {}
        rows.append({
            "domain": domain,
            "platform": entry.get("platform"),
            "products": measured,
            "count_source": source,
            "sitemap_product_urls": sitemap,
            "brand_collections": brand_info.get("brand_collections", 0),
            "brand_urls_available": bool(brand_info.get("brand_collections")),
            "full_store_cost_usd": str(money(PRICE_PER_PRODUCT * Decimal(measured or 0))),
        })

    total_products = sum(row["products"] or 0 for row in rows)
    total_cost = PRICE_PER_PRODUCT * Decimal(total_products)

    remaining = min(ACCOUNT_CREDITS, HARD_CEILING, BRIEF_CAP) - MANUAL_SPENT
    fits = total_cost <= remaining

    # A staging order that fits the remaining cap, cheapest stores first so that progress
    # is visible early and a stop mid-way is still useful.
    staging = []
    budget = remaining
    for row in sorted(rows, key=lambda r: r["products"] or 0):
        cost = PRICE_PER_PRODUCT * Decimal(row["products"] or 0)
        if cost <= budget:
            budget -= cost
            staging.append({**row, "staged": True, "budget_left_after_usd": str(money(budget))})
        else:
            staging.append({**row, "staged": False, "budget_left_after_usd": str(money(budget))})

    output = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "price_per_product_usd": str(PRICE_PER_PRODUCT),
        "account": {
            "credits_usd": str(ACCOUNT_CREDITS),
            "hard_ceiling_usd": str(HARD_CEILING),
            "brief_cap_usd": str(BRIEF_CAP),
            "manual_spent_usd": str(MANUAL_SPENT),
            "remaining_usd": str(money(remaining)),
        },
        "duplicate_factor_measured": {
            "source": "manual apify run on cosmetics.lk",
            "rows_billed": MANUAL_ROWS,
            "useful_products": MANUAL_USEFUL,
            "factor": round(MANUAL_ROWS / MANUAL_USEFUL, 2),
            "note": "topapi reads native store feeds and states duplicates are not "
                    "charged, so this factor is NOT applied to its estimate; it is kept "
                    "as the baseline the pilot compares against.",
        },
        "stores": rows,
        "totals": {
            "stores": len(rows),
            "products": total_products,
            "full_discovery_cost_usd": str(money(total_cost)),
            "remaining_cap_usd": str(money(remaining)),
            "fits_remaining_cap": fits,
            "shortfall_usd": "0.00" if fits else str(money(total_cost - remaining)),
        },
        "staging_order": staging,
    }

    destination = Path(args.out)
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")

    print("Full-store discovery cost at topapi prices")
    print("=" * 74)
    print(f"{'domain':26} {'platform':18} {'products':9} {'source':22} {'cost':7} brands")
    for row in sorted(rows, key=lambda r: r["products"] or 0, reverse=True):
        print(
            f"{row['domain']:26} {str(row['platform']):18} {str(row['products']):9} "
            f"{row['count_source']:22} ${row['full_store_cost_usd']:6} "
            f"{row['brand_collections']}"
        )
    print()
    print(f"total products            {total_products}")
    print(f"one full discovery        ${money(total_cost)}")
    print(f"remaining cap             ${money(remaining)}")
    print(f"fits                      {fits}"
          + ("" if fits else f"  (short by ${money(total_cost - remaining)})"))
    print()
    print("staging order (cheapest first), until the cap is reached:")
    for index, row in enumerate(staging, 1):
        mark = "OK  " if row["staged"] else "STOP"
        print(f"  {index:2}. {mark} {row['domain']:26} {str(row['products']):6} "
              f"${row['full_store_cost_usd']:6}  left ${row['budget_left_after_usd']}")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
