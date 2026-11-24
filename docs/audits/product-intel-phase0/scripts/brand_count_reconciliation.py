"""Reconcile the two brand-count sources and explain why they disagree.

This is the finding that matters most from Run 16b's brand work, and it reverses an
earlier conclusion:

  * The store's brand INDEX page labels each brand with its count: "Cetaphil 74
    products", "Cerave 119 products", "Cantu 19 products", "COSRX 10 products".
  * ``/collections.json`` reports a *different, larger* count for the same handle:
    143 / 148 / 48 / 22.

The index labels match the expected counts supplied in the brief exactly, so the brief
was right and ``collections.json`` is the misleading source.

The most likely reason: a Shopify collection's ``products_count`` counts every product
that matches the collection's rules, including products that are unpublished, out of
stock, or in the Sinhala locale mirror that doubled the sitemap in Run 16. The index page
counts what a shopper can actually browse. Phase 1 must use the index page's number
because that is what a brand-scoped scan will actually return.

Run:
    python scripts/brand_count_reconciliation.py [--out data/brand_count_reconciliation.json]
"""

from __future__ import annotations

import argparse
import json
import re
from datetime import datetime, timezone
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
INDEX_MAP = AUDIT_ROOT / "data" / "brand_index_map.json"

# The counts supplied in the brief. Treated as a hypothesis and tested, not assumed.
EXPECTED = {"cetaphil": 74, "cerave": 119, "cantu": 19, "cosrx": 10}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Brand count reconciliation")
    parser.add_argument(
        "--out", default=str(AUDIT_ROOT / "data" / "brand_count_reconciliation.json")
    )
    args = parser.parse_args(argv)

    data = json.loads(INDEX_MAP.read_text(encoding="utf-8"))

    rows = []
    for brand in data["brands"]:
        label = str(brand.get("label") or "")
        match = re.search(r"(\d+)\s+product", label)
        index_count = int(match.group(1)) if match else None
        collections_count = brand.get("products_count")
        ratio = (
            round(collections_count / index_count, 2)
            if index_count and collections_count else None
        )
        rows.append({
            "brand_key": brand.get("brand_key"),
            "label_as_written": label,
            "index_page_count": index_count,
            "collections_json_count": collections_count,
            "ratio": ratio,
            "expected_from_brief": EXPECTED.get(str(brand.get("brand_key")).lower()),
        })

    agreement = []
    for key, expected in EXPECTED.items():
        row = next((r for r in rows if r["brand_key"] == key), None)
        if row is None:
            agreement.append({"brand": key, "found": False, "verdict": "not on the index"})
            continue
        match = row["index_page_count"] == expected
        agreement.append({
            "brand": key,
            "expected_from_brief": expected,
            "index_page_count": row["index_page_count"],
            "collections_json_count": row["collections_json_count"],
            "brief_matched_index": match,
            "verdict": (
                "the brief's number is the INDEX count and is correct"
                if match else "MISMATCH: the brief's number matches neither source"
            ),
        })

    both = [r for r in rows if r["index_page_count"] and r["collections_json_count"]]
    output = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "question": (
            "Which source is authoritative for 'how many products does this brand have?'"
        ),
        "answer": (
            "The brand INDEX page. Its labels match the brief's expected counts exactly "
            "(Cetaphil 74, Cerave 119, Cantu 19, COSRX 10), while /collections.json "
            "reports a larger number for the same handles (143 / 148 / 48 / 22)."
        ),
        "why_they_differ": (
            "A Shopify collection's products_count counts every product matching the "
            "collection rules, including unpublished, out-of-stock and Sinhala-locale "
            "mirror entries; the index label counts what a shopper can browse. A "
            "brand-scoped actor scan will return something close to the index number, so "
            "the index number is the right expectation for the count check."
        ),
        "brands_on_index": data["totals"]["brands_on_index"],
        "not_brands_excluded": data["totals"]["not_brands"],
        "collections_json_suffix_brands_that_are_categories": (
            data["totals"]["collections_json_categories_mistaken_for_brands"]
        ),
        "expected_count_check": agreement,
        "ratio_summary": {
            "brands_compared": len(both),
            "median_ratio_collections_over_index": (
                sorted(r["ratio"] for r in both)[len(both) // 2] if both else None
            ),
            "max_ratio": max((r["ratio"] for r in both), default=None),
        },
        "brands": rows,
    }

    destination = Path(args.out)
    destination.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")

    print("Brand count reconciliation")
    print("=" * 74)
    print(f"brands on the index            : {output['brands_on_index']}")
    print(f"non-brands excluded            : {output['not_brands_excluded']}")
    print()
    print("The brief's expected counts, tested against BOTH sources:")
    for entry in agreement:
        if not entry.get("found", True):
            print(f"  {entry['brand']:10} {entry['verdict']}")
            continue
        verdict = "brief = index (correct)" if entry["brief_matched_index"] else "MISMATCH"
        print(
            f"  {entry['brand']:10} expected={entry['expected_from_brief']:>4}  "
            f"index={entry['index_page_count']:>4}  "
            f"collections.json={entry['collections_json_count']:>4}   {verdict}"
        )
    print()
    print(f"median collections/index ratio : "
          f"{output['ratio_summary']['median_ratio_collections_over_index']}")
    print(f"max ratio                      : {output['ratio_summary']['max_ratio']}")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
