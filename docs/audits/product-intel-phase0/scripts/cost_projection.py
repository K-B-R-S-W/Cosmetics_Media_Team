"""Compute the per-1,000 and monthly cost projections from verified prices.

Every figure in REPORT.md §9 comes from here, so the arithmetic is reproducible rather
than typed by hand. It reads the verified FREE-tier prices and the real catalogue sizes
measured by the platform probe.

Run:
    python scripts/cost_projection.py [--out data/cost_projection.json]
"""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
DATA = AUDIT_ROOT / "data"

# Verified FREE-tier per-item prices (data/actor_pricing_tiers.json).
PRICES = {
    "topapi/ecommerce-product-scraper": Decimal("0.00045"),
    "subimpact/shopify-store-products": Decimal("0.0005"),
    "owlabee/ecommerce-scraper": Decimal("0.0007"),
    "digital_influx/product-data": Decimal("0.004"),
    "apify/e-commerce-scraping-tool": Decimal("0.006"),
}

# Measured catalogue size: 10,174 (10 Shopify competitor stores) + 1,239 (own, sitemap).
COMPETITOR_PRODUCTS = 10174
OWN_PRODUCTS = 1239
TOTAL_PRODUCTS = COMPETITOR_PRODUCTS + OWN_PRODUCTS

# Weekly full discovery = one catalogue per week.
WEEKS_PER_MONTH = Decimal("52") / Decimal("12")
DAYS_PER_MONTH = Decimal("365") / Decimal("12")
# Assumption, explicitly flagged: daily refresh covers this share of each catalogue.
TRACKED_SHARE = Decimal("0.25")

# Median catalogue size across the 17 domains, for the "per store" column.
MEDIAN_STORE_PRODUCTS = 566


def money(value: Decimal) -> Decimal:
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Cost projections")
    parser.add_argument("--out", default=str(DATA / "cost_projection.json"))
    args = parser.parse_args(argv)

    tracked = int(TOTAL_PRODUCTS * TRACKED_SHARE)
    rows = []
    for actor, price in PRICES.items():
        per_1000 = price * 1000
        per_store = price * MEDIAN_STORE_PRODUCTS
        sweep = price * COMPETITOR_PRODUCTS
        weekly = price * TOTAL_PRODUCTS * WEEKS_PER_MONTH
        daily = price * tracked * DAYS_PER_MONTH
        rows.append({
            "actor": actor,
            "price_per_product_usd": str(price),
            "per_1000_products_usd": str(money(per_1000)),
            "per_median_store_usd": str(money(per_store)),
            "full_10174_sweep_usd": str(money(sweep)),
            "weekly_full_discovery_usd": str(money(weekly)),
            "daily_refresh_tracked_usd": str(money(daily)),
            "monthly_total_usd": str(money(weekly + daily)),
        })

    output = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "inputs": {
            "competitor_products": COMPETITOR_PRODUCTS,
            "own_products": OWN_PRODUCTS,
            "total_products": TOTAL_PRODUCTS,
            "tracked_products": tracked,
            "tracked_share_assumed": str(TRACKED_SHARE),
            "weeks_per_month": str(WEEKS_PER_MONTH),
            "days_per_month": str(DAYS_PER_MONTH),
            "median_store_products": MEDIAN_STORE_PRODUCTS,
        },
        "assumptions": [
            "weekly full discovery = one whole catalogue per week",
            f"daily refresh = the newest price/stock for {TRACKED_SHARE:.0%} of each "
            "catalogue (ASSUMPTION - dominates the monthly figure)",
            "excludes failed re-runs, proxy surcharges, reviews and compute overage",
            "residential proxy on topapi adds $0.0076/product, i.e. 17x the base price",
        ],
        "rows": rows,
    }

    destination = Path(args.out)
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")

    print(f"catalogue: {COMPETITOR_PRODUCTS} competitor + {OWN_PRODUCTS} own = {TOTAL_PRODUCTS}")
    print(f"tracked for daily refresh: {tracked} ({TRACKED_SHARE:.0%})")
    print()
    header = (
        f"{'actor':36} {'per1k':>8} {'perStore':>9} {'10kSweep':>9} "
        f"{'weekly':>9} {'daily':>9} {'monthly':>10}"
    )
    print(header)
    for row in rows:
        print(
            f"{row['actor']:36} {row['per_1000_products_usd']:>8} "
            f"{row['per_median_store_usd']:>9} {row['full_10174_sweep_usd']:>9} "
            f"{row['weekly_full_discovery_usd']:>9} {row['daily_refresh_tracked_usd']:>9} "
            f"{row['monthly_total_usd']:>10}"
        )
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
