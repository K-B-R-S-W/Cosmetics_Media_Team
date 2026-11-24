"""Step A2.3b — separate BRAND collections from CATEGORY collections, offline.

A first pass at brand-URL discovery treated every Shopify collection as a brand
landing page. That is wrong: cosmetics.lk's `/collections.json` lists 292 collections,
and "Accessories", "Acne Treatment" and "All Products" are categories, not brands. A
brand-scoped scan built on unfiltered collections would silently queue category crawls
and report them as brands.

This script reads the collections already saved by brand_url_discovery.py (no new
requests), separates them using each store's own naming convention, and compares the
brand counts against the expectations in the brief:

    Cetaphil 74, CeraVe 119, Cantu 19, COSRX 10

Those numbers are treated as claims to verify, not facts.

Run:
    python scripts/brand_collection_filter.py [--out data/brand_collections.json]
"""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
AUDIT = AUDIT_ROOT / "data" / "brand_url_map.json"

# Expected brand collection sizes from the brief. Verified below, never trusted.
EXPECTED_COUNTS = {"Cetaphil": 74, "CeraVe": 119, "Cantu": 19, "COSRX": 10}

# Per-store convention that marks a collection as a BRAND rather than a category.
# cosmetics.lk appends "-in-sri-lanka" to its brand collections, which is the only
# reliable separator on a store whose categories are named like products.
BRAND_SUFFIX = {"cosmetics.lk": "-in-sri-lanka"}

# Collection handles that are obviously not brands, whatever the store calls them.
NON_BRAND_HANDLES = {
    "all", "all-products", "all-products-in-sri-lanka", "frontpage", "new-arrivals",
    "best-sellers", "sale", "offers", "accessories", "gift-sets", "travel-size",
}

# Category words that indicate a merchandising collection rather than a brand.
CATEGORY_WORDS = (
    "skin", "hair", "acne", "serum", "cream", "sunscreen", "cleanser", "toner",
    "shampoo", "conditioner", "mask", "oil", "lotion", "makeup", "fragrance",
    "product", "offer", "sale", "deal", "bundle", "combo", "gift", "new", "best",
    "under", "above", "below", "for-", "men", "women", "baby", "kids", "body",
    "face", "eye", "lip", "nail", "tool", "brush", "device",
)


def looks_like_category(title: str, handle: str) -> bool:
    lowered = f"{title or ''} {handle}".lower()
    return any(word in lowered for word in CATEGORY_WORDS)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Separate brand collections from categories")
    parser.add_argument("--out", default=str(AUDIT_ROOT / "data" / "brand_collections.json"))
    args = parser.parse_args(argv)

    discovery = json.loads(AUDIT.read_text(encoding="utf-8"))
    output: dict = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "note": (
            "Offline pass over the collections already fetched. No new HTTP request, "
            "so this cannot trigger another 429."
        ),
        "stores": [],
        "expected_count_check": [],
    }

    print("Brand vs category collections (offline, no new requests)")
    print("=" * 74)

    for store in discovery.get("stores", []):
        domain = store["domain"]
        brands = store.get("brands", [])
        if not brands:
            continue

        suffix = BRAND_SUFFIX.get(domain)
        accepted, rejected = [], []
        for entry in brands:
            handle = str(entry.get("handle") or "").split("/")[-1].lower()
            title = str(entry.get("title") or "")
            url = entry.get("url") or ""

            if suffix:
                # The store's own convention is authoritative when it exists.
                is_brand = handle.endswith(suffix)
            else:
                is_brand = (
                    handle not in NON_BRAND_HANDLES
                    and not looks_like_category(title, handle)
                )
            record = {
                "title": title,
                "handle": handle or url.rstrip("/").split("/")[-1],
                "url": url,
                "products_count": entry.get("products_count"),
            }
            (accepted if is_brand else rejected).append(record)

        # Does /collections.json even carry a product count?
        counts_present = sum(1 for entry in accepted if entry.get("products_count") is not None)
        output["stores"].append({
            "domain": domain,
            "collections_total": len(brands),
            "brand_collections": len(accepted),
            "category_collections_rejected": len(rejected),
            "selection_rule": (
                f"handle ends with {suffix!r}" if suffix
                else "handle/title does not look like a category"
            ),
            "product_counts_available": counts_present,
            "brands": accepted,
            "rejected_sample": rejected[:8],
        })
        print(
            f"{domain:24} {len(brands):4} collections -> "
            f"{len(accepted):4} brand, {len(rejected):4} category"
            f"{'' if counts_present else '  (no counts in JSON)'}"
        )

    # Compare the brief's expected counts against what the collection actually says.
    print()
    print("Expected brand counts from the brief, checked against the collection data:")
    cosmetics = next(
        (s for s in output["stores"] if s["domain"] == "cosmetics.lk"), None
    )
    for brand, expected in EXPECTED_COUNTS.items():
        found = None
        if cosmetics:
            for entry in cosmetics["brands"]:
                handle = entry["handle"]
                if brand.lower().replace(" ", "-") in handle:
                    found = entry
                    break
        output["expected_count_check"].append({
            "brand": brand,
            "expected_products": expected,
            "collection_found": bool(found),
            "collection_handle": found["handle"] if found else None,
            "reported_products_count": found.get("products_count") if found else None,
            "verdict": (
                "UNVERIFIED: /collections.json carries no products_count, so the "
                "expected number cannot be confirmed from this source"
                if found and found.get("products_count") is None
                else ("matched" if found and found.get("products_count") == expected
                      else ("MISMATCH" if found else "collection not found"))
            ),
        })
        entry = output["expected_count_check"][-1]
        print(
            f"  {brand:10} expected {expected:4} | found={entry['collection_found']} "
            f"| reported={entry['reported_products_count']} | {entry['verdict']}"
        )

    destination = Path(args.out)
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")

    gaps = [s["domain"] for s in discovery.get("stores", []) if not s.get("brands")]
    print()
    print(f"stores that can only offer FULL scans: {len(gaps)} -> {', '.join(gaps)}")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
