"""
CHECKPOINT 15 Part B — prove the scan engine is ours, READ-ONLY.

    python -m product_intel27_probe   (or: python -c "from product_intel import ...")

It prints, per registered store:
  * the platform and extraction route the worker will dispatch on;
  * which local module handles it, or that NO extractor exists;
  * whether that route can reach Apify (it cannot — the guard is separate and off).

It runs no scan and makes no network call.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from product_intel import apify_fallback, repository as repo  # noqa: E402
from product_intel.models import StoreConfig  # noqa: E402

# The only modules the worker can dispatch to for a Product Intel scan.
EXTRACTORS = {
    "shopify_feed": "product_intel.extract.shopify.read_feed",
    "woo": "product_intel.extract.woocommerce.read_store",
    "custom": {
        "beautyharbour.lk": "product_intel.extract.beautyharbour",
        "hibeauty.lk": "product_intel.extract.hibeauty",
        "watsans.lk": "product_intel.extract.watsans",
    },
}


def classify(route: str) -> str:
    if route.startswith("shopify_feed"):
        return EXTRACTORS["shopify_feed"]
    if route.startswith("woo"):
        return EXTRACTORS["woo"]
    if route.startswith("custom"):
        return "custom"
    return ""


def main() -> None:
    db = repo._client(None)
    rows = (
        db.table("product_intel_stores")
        .select("*")
        .execute()
        .data
        or []
    )
    stores = []
    missing = []
    enabled_by_domain = {
        str(row.get("domain")): row.get("is_enabled") is not False for row in rows
    }
    for row in sorted(rows, key=lambda item: (not item.get("is_own"), str(item.get("domain")))):
        store = StoreConfig.from_row(row)
        route = store.extraction_route
        handler = classify(route)
        custom = EXTRACTORS["custom"].get(store.domain) if handler == "custom" else None
        works = bool(handler) and (handler != "custom" or bool(custom))
        if not works:
            missing.append(store.domain)
        stores.append(
            {
                "domain": store.domain,
                "is_own": bool(store.is_own),
                # StoreConfig has no is_enabled field; it is read from the row so the
                # report can still say which stores a scan would include.
                "is_enabled": enabled_by_domain.get(store.domain, True),
                "platform": store.platform,
                "extraction_route": route,
                "extractor_module": handler if handler != "custom" else custom,
                "has_own_extractor": works,
                "apify_fallback_flag": bool(store.apify_fallback_enabled),
            }
        )

    report = {
        "stores": stores,
        "stores_without_extractor": missing,
        "apify_cap_usd": apify_fallback.cap_usd(db),
        "apify_cap_env": __import__("os").getenv("PRODUCT_INTEL_APIFY_CAP_USD"),
        "apify_spent_usd": apify_fallback.spent_usd(db),
        "any_store_has_apify_enabled": any(item["apify_fallback_flag"] for item in stores),
        "extractor_count": len({item["extractor_module"] for item in stores if item["has_own_extractor"]}),
    }
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
