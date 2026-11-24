"""Step D-matching — how much identifier data actually exists, and what would match.

The approved matching priority is: exact valid GTIN/EAN/UPC, then manufacturer code,
then normalised brand + name + size/variant. PRICE IS NEVER A MATCH KEY.

Before designing any of that, Phase 0 has to answer one factual question: do the
stores even publish identifiers? This script measures, over the real public catalogues
saved by the seed-case step:

  * the share of products with a usable GTIN/EAN/UPC (validated by check digit);
  * the share with an SKU / MPN;
  * how many of OUR products would resolve under each tier of the priority;
  * how many matches would land in the review queue (i.e. could not be decided
    automatically and need a human);
  * unit-price parsing problems (LKR per 100 ml / 100 g).

Offline: it reads the saved JSON only and makes no network call.

Run:
    python scripts/matching_experiment.py [--out data/matching_experiment.json]
"""

from __future__ import annotations

import argparse
import json
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
RAW_ROOT = Path(r"E:\product-intel-phase0-raw")

# Stores whose public catalogue JSON was saved. cosmetics.lk is excluded because it
# answers 403 on /products.json; its coverage comes from the sitemap instead.
CATALOGUES = (
    "essentials.lk",
    "libertystore.lk",
    "blushme.lk",
    "angelsbeauty.lk",
    "naturalcosmeticslk.com",
    "luxessebeauty.lk",
    "janet.lk",
    "runrabbit.lk",
    "orionxoxo.lk",
    "lk.spaceylon.com",
)

# A size/volume token such as 100ml, 236 ml, 50g, 1.5L, 30 sachets.
SIZE_RE = re.compile(
    r"(\d+(?:\.\d+)?)\s*(ml|mls|millilitre|milliliter|l|litre|liter|g|gm|gms|gram|grams|kg|oz|sachets?)\b",
    re.I,
)
UNIT_TO_BASE = {
    "ml": ("ml", 1.0), "mls": ("ml", 1.0),
    "millilitre": ("ml", 1.0), "milliliter": ("ml", 1.0),
    "l": ("ml", 1000.0), "litre": ("ml", 1000.0), "liter": ("ml", 1000.0),
    "g": ("g", 1.0), "gm": ("g", 1.0), "gms": ("g", 1.0),
    "gram": ("g", 1.0), "grams": ("g", 1.0), "kg": ("g", 1000.0),
    "oz": ("g", 28.3495), "sachet": ("sachet", 1.0), "sachets": ("sachet", 1.0),
}


def gtin_is_valid(value: str | None) -> bool:
    """GS1 check digit for EAN-8/12/13/14, UPC and GTIN. A wrong length is invalid."""
    digits = re.sub(r"\D", "", str(value or ""))
    if len(digits) not in (8, 12, 13, 14):
        return False
    body, check = digits[:-1], int(digits[-1])
    total = 0
    # Weights alternate 3,1 from the rightmost body digit.
    for index, character in enumerate(reversed(body)):
        total += int(character) * (3 if index % 2 == 0 else 1)
    return (10 - total % 10) % 10 == check


def parse_size(title: str) -> dict:
    """(base unit, amount) from a product title, plus any ambiguity worth flagging."""
    matches = SIZE_RE.findall(str(title or ""))
    if not matches:
        return {"found": False, "raw": None, "base_unit": None, "amount": None,
                "ambiguous": False, "match_count": 0}
    parsed = []
    for amount, unit in matches:
        base_unit, factor = UNIT_TO_BASE.get(unit.lower(), (unit.lower(), 1.0))
        parsed.append((base_unit, float(amount) * factor))
    units = {unit for unit, _value in parsed}
    return {
        "found": True,
        "raw": matches[0][0] + matches[0][1],
        "base_unit": parsed[0][0],
        "amount": parsed[0][1],
        # Two different unit families in one title ("100ml + 50g free") cannot be
        # turned into one unit price without a decision, so it is flagged, not guessed.
        "ambiguous": len(units) > 1 or len(parsed) > 1,
        "match_count": len(parsed),
    }


def normalise_name(text: str) -> str:
    """Lowercase, strip parentheticals, punctuation and filler words."""
    value = str(text or "").lower()
    value = re.sub(r"\([^)]*\)", " ", value)
    value = re.sub(r"[^a-z0-9\s.]", " ", value)
    value = re.sub(r"\b(the|and|with|for|of|free|new|combo|pack)\b", " ", value)
    return re.sub(r"\s+", " ", value).strip()


def load_catalogue(domain: str) -> list[dict]:
    path = RAW_ROOT / domain / "products.json"
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return data if isinstance(data, list) else []


def analyse(domain: str, products: list[dict]) -> dict:
    """Identifier availability and unit-price parsing for one store."""
    total = len(products)
    with_barcode = 0
    with_valid_gtin = 0
    with_sku = 0
    barcode_shapes: Counter = Counter()
    size_found = 0
    size_ambiguous = 0
    brands: Counter = Counter()

    for product in products:
        if not isinstance(product, dict):
            continue
        variants = [v for v in (product.get("variants") or []) if isinstance(v, dict)]
        barcodes = [v.get("barcode") for v in variants if v.get("barcode")]
        if barcodes:
            with_barcode += 1
            for barcode in barcodes:
                barcode_shapes[len(re.sub(r"\D", "", str(barcode)))] += 1
            if any(gtin_is_valid(barcode) for barcode in barcodes):
                with_valid_gtin += 1
        if any(v.get("sku") for v in variants):
            with_sku += 1
        size = parse_size(product.get("title"))
        if size["found"]:
            size_found += 1
            if size["ambiguous"]:
                size_ambiguous += 1
        vendor = str(product.get("vendor") or "").strip()
        if vendor:
            brands[vendor] += 1

    return {
        "domain": domain,
        "products": total,
        "with_barcode": with_barcode,
        "with_valid_gtin": with_valid_gtin,
        "with_sku": with_sku,
        "barcode_pct": round(100 * with_barcode / total, 2) if total else 0.0,
        "valid_gtin_pct": round(100 * with_valid_gtin / total, 2) if total else 0.0,
        "sku_pct": round(100 * with_sku / total, 2) if total else 0.0,
        "barcode_digit_lengths": dict(barcode_shapes),
        "size_parsed": size_found,
        "size_unparsed": total - size_found,
        "size_parse_pct": round(100 * size_found / total, 2) if total else 0.0,
        "size_ambiguous": size_ambiguous,
        "distinct_vendors": len(brands),
        "top_vendors": brands.most_common(5),
    }


def match_experiment(catalogues: dict[str, list[dict]]) -> dict:
    """Would our products find a competitor product, and at which tier?

    OUR side is not available in this read-only run (cosmetics.lk refuses
    /products.json), so the experiment runs competitor-to-competitor: the same
    Cetaphil products appear in several stores, which measures whether the identifier
    tiers can actually fire on real data.
    """
    # Tier 1: exact valid GTIN shared between two stores.
    gtin_index: dict[str, list[tuple[str, str]]] = {}
    for domain, products in catalogues.items():
        for product in products:
            for variant in product.get("variants") or []:
                if not isinstance(variant, dict):
                    continue
                barcode = variant.get("barcode")
                if not barcode or not gtin_is_valid(barcode):
                    continue
                key = re.sub(r"\D", "", str(barcode))
                gtin_index.setdefault(key, []).append((domain, product.get("title") or ""))

    tier1_matches = [
        {"gtin": gtin, "hits": hits}
        for gtin, hits in gtin_index.items()
        if len({domain for domain, _title in hits}) > 1
    ]

    # Tier 3: normalised brand + name + size, across stores.
    name_index: dict[str, list[dict]] = {}
    for domain, products in catalogues.items():
        for product in products:
            brand = normalise_name(product.get("vendor"))
            name = normalise_name(product.get("title"))
            size = parse_size(product.get("title"))
            if not brand or not name or not size["found"]:
                continue
            key = f"{brand}|{name}|{size['base_unit']}:{size['amount']}"
            name_index.setdefault(key, []).append({
                "domain": domain,
                "title": product.get("title"),
                "price": (product.get("variants") or [{}])[0].get("price")
                if isinstance((product.get("variants") or [{}])[0], dict) else None,
            })

    tier3_groups = [
        {"key": key, "hits": hits}
        for key, hits in name_index.items()
        if len({hit["domain"] for hit in hits}) > 1
    ]

    # A tier-3 hit is auto-safe only when exactly one candidate exists per store and
    # the sizes agree exactly; anything else goes to the review queue.
    review_queue = [
        group for group in tier3_groups
        if len(group["hits"]) > 1
    ]

    return {
        "tier1_gtin_matches": len(tier1_matches),
        "tier1_examples": tier1_matches[:5],
        "tier2_mpn": {
            "note": "no MPN column exists in the public Shopify catalogue JSON",
            "available": False,
        },
        "tier3_name_size_groups": len(tier3_groups),
        "tier3_examples": [
            {"key": group["key"],
             "hits": [f"{hit['domain']}: {hit['title']} @ {hit['price']}" for hit in group["hits"][:4]]}
            for group in tier3_groups[:8]
        ],
        "review_queue_groups": len(review_queue),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Offline matching experiment")
    parser.add_argument("--out", default=str(AUDIT_ROOT / "data" / "matching_experiment.json"))
    args = parser.parse_args(argv)

    catalogues = {}
    per_store = []
    for domain in CATALOGUES:
        products = load_catalogue(domain)
        if not products:
            per_store.append({"domain": domain, "products": 0,
                              "note": "no saved catalogue (probe blocked or not Shopify)"})
            continue
        catalogues[domain] = products
        per_store.append(analyse(domain, products))
        print(f"{domain:26} products={len(products)}")

    totals = {
        "products": sum(entry.get("products", 0) for entry in per_store),
        "with_barcode": sum(entry.get("with_barcode", 0) for entry in per_store),
        "with_valid_gtin": sum(entry.get("with_valid_gtin", 0) for entry in per_store),
        "with_sku": sum(entry.get("with_sku", 0) for entry in per_store),
        "size_parsed": sum(entry.get("size_parsed", 0) for entry in per_store),
        "size_ambiguous": sum(entry.get("size_ambiguous", 0) for entry in per_store),
    }
    products = totals["products"] or 1
    totals.update({
        "barcode_pct": round(100 * totals["with_barcode"] / products, 2),
        "valid_gtin_pct": round(100 * totals["with_valid_gtin"] / products, 2),
        "sku_pct": round(100 * totals["with_sku"] / products, 2),
        "size_parse_pct": round(100 * totals["size_parsed"] / products, 2),
    })

    output = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "method": "offline over saved public catalogues; no network call",
        "priority_used": [
            "1. exact valid GTIN/EAN/UPC (GS1 check digit verified)",
            "2. manufacturer code (MPN)",
            "3. normalised brand + name + size/variant",
            "never price",
        ],
        "per_store": per_store,
        "totals": totals,
        "match_experiment": match_experiment(catalogues),
        "limitations": [
            "OUR OWN catalogue could not be read: cosmetics.lk answers 403 on /products.json.",
            "Shopify's public JSON carries no MPN field, so tier 2 cannot be measured.",
            "Vendors are Shopify 'vendor' values, which are the brand only when the store "
            "uses the field consistently; mismatches are a review-queue signal, not an error.",
        ],
    }

    destination = Path(args.out)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")

    print()
    print(f"products analysed      : {totals['products']}")
    print(f"with any barcode       : {totals['with_barcode']} ({totals['barcode_pct']}%)")
    print(f"with a VALID GTIN      : {totals['with_valid_gtin']} ({totals['valid_gtin_pct']}%)")
    print(f"with an SKU            : {totals['with_sku']} ({totals['sku_pct']}%)")
    print(f"size parsed from title : {totals['size_parsed']} ({totals['size_parse_pct']}%)")
    print(f"size ambiguous         : {totals['size_ambiguous']}")
    experiment = output["match_experiment"]
    print(f"tier1 GTIN matches     : {experiment['tier1_gtin_matches']}")
    print(f"tier3 name+size groups : {experiment['tier3_name_size_groups']}")
    print(f"needing review         : {experiment['review_queue_groups']}")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
