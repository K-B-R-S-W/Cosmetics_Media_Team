"""Step D-identifiers — is a usable GTIN hiding in the SKU field?

Finding that made this script necessary: Shopify's public ``/products.json`` does not
expose a ``barcode`` field AT ALL (the key is absent from every variant, not null), so a
pipeline that only reads ``barcode`` concludes that no store publishes a GTIN - which
would be wrong. Many stores put the real EAN in the SKU instead.

This script checks, for the catalogues already saved:
  * how many SKUs are a syntactically valid GTIN (GS1 check digit verified);
  * how many would therefore support the top matching tier;
  * whether the same GTIN appears in more than one store (a real, automatic match).

Offline. No network call.

Run:
    python scripts/sku_gtin_analysis.py [--out data/sku_gtin_analysis.json]
"""

from __future__ import annotations

import argparse
import json
import re
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
RAW_ROOT = Path(r"E:\product-intel-phase0-raw")

# Every Shopify catalogue saved by collect_catalogues.py.
DOMAINS = (
    "angelsbeauty.lk", "blushme.lk", "essentials.lk", "janet.lk", "libertystore.lk",
    "lk.spaceylon.com", "luxessebeauty.lk", "naturalcosmeticslk.com", "orionxoxo.lk",
    "runrabbit.lk",
)


def gtin_is_valid(value: str | None) -> bool:
    """GS1 check digit for GTIN-8/12/13/14. Anything else is not a usable GTIN."""
    digits = re.sub(r"\D", "", str(value or ""))
    if len(digits) not in (8, 12, 13, 14):
        return False
    body, check = digits[:-1], int(digits[-1])
    total = 0
    for index, character in enumerate(reversed(body)):
        total += int(character) * (3 if index % 2 == 0 else 1)
    return (10 - total % 10) % 10 == check


def analyse_domain(domain: str) -> dict:
    path = RAW_ROOT / domain / "products.json"
    if not path.exists():
        return {"domain": domain, "products": 0, "note": "no saved catalogue"}
    products = json.loads(path.read_text(encoding="utf-8"))

    variants = 0
    sku_present = 0
    sku_valid_gtin = 0
    sku_digit_lengths: Counter = Counter()
    valid_gtins: list[tuple[str, str]] = []

    for product in products:
        for variant in product.get("variants") or []:
            if not isinstance(variant, dict):
                continue
            variants += 1
            sku = variant.get("sku")
            if not sku:
                continue
            sku_present += 1
            digits = re.sub(r"\D", "", str(sku))
            sku_digit_lengths[len(digits)] += 1
            if gtin_is_valid(sku):
                # Only count it when the SKU IS the digits, not when it merely contains
                # them: "3499320016049-P" is a store-added suffix, not a clean GTIN.
                if digits == str(sku).strip():
                    sku_valid_gtin += 1
                    valid_gtins.append((digits, product.get("title") or ""))

    return {
        "domain": domain,
        "products": len(products),
        "variants": variants,
        "sku_present": sku_present,
        "sku_valid_gtin_exact": sku_valid_gtin,
        "sku_pct": round(100 * sku_present / variants, 2) if variants else 0.0,
        "valid_gtin_pct": round(100 * sku_valid_gtin / variants, 2) if variants else 0.0,
        "sku_digit_lengths": dict(sorted(sku_digit_lengths.items())),
        "valid_gtins": valid_gtins,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="SKU-as-GTIN analysis (offline)")
    parser.add_argument("--out", default=str(AUDIT_ROOT / "data" / "sku_gtin_analysis.json"))
    args = parser.parse_args(argv)

    per_store = [analyse_domain(domain) for domain in DOMAINS]

    # A GTIN that appears in two different stores is an automatic, trustworthy match.
    by_gtin: dict[str, list[tuple[str, str]]] = defaultdict(list)
    for entry in per_store:
        for gtin, title in entry.get("valid_gtins", []):
            by_gtin[gtin].append((entry["domain"], title))
    cross_store = {
        gtin: hits for gtin, hits in by_gtin.items()
        if len({domain for domain, _title in hits}) > 1
    }

    totals = {
        "products": sum(entry.get("products", 0) for entry in per_store),
        "variants": sum(entry.get("variants", 0) for entry in per_store),
        "sku_present": sum(entry.get("sku_present", 0) for entry in per_store),
        "sku_valid_gtin_exact": sum(entry.get("sku_valid_gtin_exact", 0) for entry in per_store),
        "distinct_valid_gtins": len(by_gtin),
        "gtins_in_two_or_more_stores": len(cross_store),
    }
    variants = totals["variants"] or 1
    totals["sku_pct"] = round(100 * totals["sku_present"] / variants, 2)
    totals["valid_gtin_pct"] = round(100 * totals["sku_valid_gtin_exact"] / variants, 2)

    output = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "question": "Does the public catalogue expose a usable GTIN at all?",
        "answer": {
            "barcode_field": (
                "Shopify /products.json does not include a 'barcode' key on variants, so "
                "reading barcode alone finds 0 GTINs. The SKU field is the only identifier."
            ),
            "sku_as_gtin": (
                "A SKU that is exactly a valid 8/12/13/14-digit GS1 number is usable as "
                "an exact identifier."
            ),
        },
        "per_store": [{key: value for key, value in entry.items() if key != "valid_gtins"}
                      for entry in per_store],
        "totals": totals,
        "cross_store_gtin_matches": [
            {"gtin": gtin, "hits": [f"{domain}: {title[:60]}" for domain, title in hits]}
            for gtin, hits in list(cross_store.items())[:20]
        ],
        "limitations": [
            "SKUs with a store suffix ('...-P', '-1') are counted separately, not as GTINs.",
            "A truncated or mistyped SKU fails the GS1 check digit, so this is conservative.",
            "cosmetics.lk could not be read (403), so our own side is not measured here.",
        ],
    }

    destination = Path(args.out)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")

    print(f"{'store':26} {'variants':9} {'sku':7} {'validGTIN':10} {'%':6}")
    for entry in per_store:
        print(
            f"{entry['domain']:26} {str(entry.get('variants', 0)):9} "
            f"{str(entry.get('sku_present', 0)):7} "
            f"{str(entry.get('sku_valid_gtin_exact', 0)):10} "
            f"{str(entry.get('valid_gtin_pct', 0)):6}"
        )
    print()
    print(f"variants total        : {totals['variants']}")
    print(f"SKU present           : {totals['sku_present']} ({totals['sku_pct']}%)")
    print(f"SKU is a valid GTIN   : {totals['sku_valid_gtin_exact']} ({totals['valid_gtin_pct']}%)")
    print(f"distinct valid GTINs  : {totals['distinct_valid_gtins']}")
    print(f"GTIN in 2+ stores     : {totals['gtins_in_two_or_more_stores']}")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
