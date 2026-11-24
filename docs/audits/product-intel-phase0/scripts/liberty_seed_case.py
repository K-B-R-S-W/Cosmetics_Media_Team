"""Condition #3 — the Liberty "sold out" seed case, answered from PUBLIC CATALOGUE data.

libertystore.lk stays deferred, so no actor will touch it. That is not a blocker for the
seed case: the store is Shopify and its robots.txt permits ``/products.json``, and the
full catalogue was already collected in Run 16 and saved outside git. The variant-level
``available`` flag in that file is the authoritative stock signal, and it costs nothing.

The condition also asks for a comparison with actor output "from a store we do run". The
only store Run 1 touched is cosmetics.lk, and **cosmetics.lk refuses /products.json
(403)**, so there is no free catalogue there to compare against. That limitation is
recorded rather than worked around.

Run:
    python scripts/liberty_seed_case.py [--out data/liberty_seed_case.json]
"""

from __future__ import annotations

import argparse
import json
import re
from datetime import datetime, timezone
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
LIBERTY = Path(r"E:\product-intel-phase0-raw\libertystore.lk\products.json")
OWN_RUN = Path(
    r"E:\product-intel-phase0-raw\cosmetics.lk"
    r"\topapi_ecommerce-product-scraper\3XgqserZVlcfPdw1F.json"
)

# The brief's seed observation: "Liberty lists Cetaphil Moisturizing Lotion and it is
# sold out". Both spellings appear in the catalogue, so both are searched.
TARGET = re.compile(r"cetaphil\s+moisturi[sz]ing\s+lotion", re.I)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Liberty sold-out seed case")
    parser.add_argument("--out", default=str(AUDIT_ROOT / "data" / "liberty_seed_case.json"))
    args = parser.parse_args(argv)

    products = json.loads(LIBERTY.read_text(encoding="utf-8"))

    matches = []
    for product in products:
        if not TARGET.search(str(product.get("title") or "")):
            continue
        variants = [v for v in (product.get("variants") or []) if isinstance(v, dict)]
        variant_rows = []
        for variant in variants:
            # Shopify's own public feed: available=False is a real out-of-stock signal,
            # not a missing value. It is never inferred from inventory_quantity.
            variant_rows.append({
                "variant_id": variant.get("id"),
                "title": variant.get("title"),
                "sku": variant.get("sku"),
                "price": variant.get("price"),
                "compare_at_price": variant.get("compare_at_price"),
                "available": variant.get("available"),
                "requires_shipping": variant.get("requires_shipping"),
            })
        any_available = any(row["available"] is True for row in variant_rows)
        matches.append({
            "title": product.get("title"),
            "handle": product.get("handle"),
            "url": f"https://libertystore.lk/products/{product.get('handle')}",
            "vendor": product.get("vendor"),
            "product_type": product.get("product_type"),
            "variant_count": len(variant_rows),
            "any_variant_available": any_available,
            "sold_out": not any_available,
            "variants": variant_rows,
        })

    # Compare against the one store an actor did run.
    comparison = {
        "actor_run_store": "cosmetics.lk",
        "possible": False,
        "reason": (
            "cosmetics.lk refuses /products.json (HTTP 403) and collection-scoped "
            "/collections/*/products.json (403 as well) while robots.txt permits them, "
            "so there is no free catalogue to compare the actor output against. The "
            "actor run on cosmetics.lk returned a single row, so it offers no stock "
            "signal either."
        ),
    }
    if OWN_RUN.exists():
        raw = json.loads(OWN_RUN.read_text(encoding="utf-8"))
        comparison["actor_run_rows"] = len(raw.get("items") or [])
        comparison["actor_run_availability_field"] = (
            "present ('InStock') on the one row returned"
        )

    output = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "method": (
            "public Shopify /products.json, read offline from the catalogue saved in "
            "Run 16; robots.txt permits the path. No new request, no actor, no spend."
        ),
        "source_file": str(LIBERTY),
        "catalogue_products": len(products),
        "target_pattern": TARGET.pattern,
        "match_count": len(matches),
        "matches": matches,
        "verdict": None,
        "comparison_with_actor_output": comparison,
    }

    if matches:
        sold_out = [m for m in matches if m["sold_out"]]
        in_stock = [m for m in matches if not m["sold_out"]]
        if sold_out and not in_stock:
            output["verdict"] = "CONFIRMED: every Cetaphil Moisturizing Lotion listing is sold out"
        elif sold_out and in_stock:
            output["verdict"] = (
                f"PARTLY CONFIRMED: {len(sold_out)} of {len(matches)} listings are sold out "
                f"and {len(in_stock)} are in stock. The brief's claim is true of one "
                f"listing, not of the product as a whole."
            )
        else:
            output["verdict"] = "CONTRADICTED: all listings are in stock"
    else:
        output["verdict"] = "NOT FOUND: no Cetaphil Moisturizing Lotion in the catalogue"

    destination = Path(args.out)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")

    print("Liberty 'sold out' seed case (offline, free)")
    print("=" * 70)
    print(f"catalogue products : {len(products)}")
    print(f"matches            : {len(matches)}")
    for match in matches:
        print()
        print(f"  {match['title']}")
        print(f"    url        : {match['url']}")
        print(f"    sold_out   : {match['sold_out']}  (variants: {match['variant_count']})")
        for variant in match["variants"]:
            print(f"      {str(variant['title']):22} price={variant['price']:>9} "
                  f"compare_at={str(variant['compare_at_price']):>9} "
                  f"available={variant['available']} sku={variant['sku']}")
    print()
    print(f"VERDICT: {output['verdict']}")
    print(f"actor comparison possible: {comparison['possible']}")
    print(f"  {comparison['reason']}")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
