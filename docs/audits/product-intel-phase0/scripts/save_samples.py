"""Save 20-item, git-safe samples from the raw catalogues.

Raw catalogues live on E: and are never committed. A sample is what makes the report's
claims checkable from a clone, so this writes a deterministic 20-product slice per
store plus the field-presence counts the report quotes.

Run:
    python scripts/save_samples.py
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
RAW_ROOT = Path(r"E:\product-intel-phase0-raw")
SAMPLES = AUDIT_ROOT / "samples"
SAMPLE_SIZE = 20

DOMAINS = (
    "angelsbeauty.lk",
    "blushme.lk",
    "essentials.lk",
    "janet.lk",
    "libertystore.lk",
    "lk.spaceylon.com",
    "luxessebeauty.lk",
    "naturalcosmeticslk.com",
    "orionxoxo.lk",
    "runrabbit.lk",
)

# The fields Step D must report on. A missing key and a null value are BOTH absent.
FIELDS = (
    "id", "handle", "title", "vendor", "product_type", "tags", "body_html",
    "published_at", "variants", "options", "images",
)
VARIANT_FIELDS = (
    "id", "title", "sku", "barcode", "price", "compare_at_price", "available",
    "option1", "option2", "option3", "grams", "weight", "weight_unit",
)


def field_matrix(products: list[dict]) -> dict:
    """Percent non-null for each product field, and for each variant field."""
    total = len(products) or 1
    product_counts = {name: 0 for name in FIELDS}
    variant_counts = {name: 0 for name in VARIANT_FIELDS}
    variants_seen = 0

    for product in products:
        for name in FIELDS:
            value = product.get(name)
            if value not in (None, "", [], {}):
                product_counts[name] += 1
        for variant in product.get("variants") or []:
            if not isinstance(variant, dict):
                continue
            variants_seen += 1
            for name in VARIANT_FIELDS:
                value = variant.get(name)
                if value not in (None, ""):
                    variant_counts[name] += 1

    return {
        "products": len(products),
        "product_fields_pct": {
            name: round(100 * count / total, 1) for name, count in product_counts.items()
        },
        "variants_seen": variants_seen,
        "variant_fields_pct": {
            name: (round(100 * count / variants_seen, 1) if variants_seen else 0.0)
            for name, count in variant_counts.items()
        },
        "variant_key_absent": {
            name: name not in (products[0].get("variants") or [{}])[0]
            if products and products[0].get("variants") else False
            for name in VARIANT_FIELDS
        },
    }


def main() -> int:
    SAMPLES.mkdir(parents=True, exist_ok=True)
    summary = {"generated_at": datetime.now(timezone.utc).isoformat(),
               "note": "20-item slices of the public catalogues; raw data stays outside git",
               "stores": {}}

    for domain in DOMAINS:
        source = RAW_ROOT / domain / "products.json"
        if not source.exists():
            print(f"{domain:26} no catalogue")
            continue
        products = json.loads(source.read_text(encoding="utf-8"))
        matrix = field_matrix(products)

        sample = {
            "domain": domain,
            "product_count": len(products),
            "field_matrix": matrix,
            "items": products[:SAMPLE_SIZE],
        }
        destination = SAMPLES / f"{domain.replace('.', '_')}_sample.json"
        destination.write_text(json.dumps(sample, indent=2, ensure_ascii=False), encoding="utf-8")
        summary["stores"][domain] = {
            "product_count": len(products),
            "sample_file": destination.name,
            "field_matrix": matrix,
        }
        variant_pct = matrix["variant_fields_pct"]
        print(
            f"{domain:26} products={len(products):5} "
            f"sku={variant_pct.get('sku')}% barcode={variant_pct.get('barcode')}% "
            f"sample={destination.name}"
        )

    (AUDIT_ROOT / "data" / "field_completeness.json").write_text(
        json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    print(f"\nwrote {len(summary['stores'])} samples to {SAMPLES}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
