"""1c.2: what does read-time duplicate grouping actually resolve?

READ ONLY, writes nothing.

Two candidate group keys are measured against the 280 pending rows:

  A. name + size + barcode        the key the owner specified
  B. name + size (barcode ignored) what a "duplicate own variant" really is,
                                  because every duplicate group in this catalogue
                                  has DIFFERENT barcodes (regional editions)

For the ambiguous queue, a row is resolved when, after collapsing the duplicate
own variants into one group, the offer maps to exactly ONE group.
"""

from __future__ import annotations

import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import experiments  # noqa: E402
from product_intel import repository as repo  # noqa: E402
from product_intel.matching import (  # noqa: E402
    RULE_SCORE,
    _name_score,
    exact_name_key,
    size_text,
)

OUT = Path("E:/kilo-tmp/checkpoint12")


def _key_with_barcode(row):
    return (exact_name_key(row), size_text(row), str(row.get("gtin") or row.get("barcode") or ""))


def _key_without_barcode(row):
    return (exact_name_key(row), size_text(row))


def main() -> int:
    experiments.set_flags(
        unit_label_rule="label_noise",
        title_normalisation="v2",
        bundle_set_rule=True,
        edition_match_rule=True,
        descriptor_match_rule=True,
    )
    variants = {str(r.get("id")): r for r in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(r.get("id")): r for r in repo.select_all(repo.OFFERS)}
    matches = repo.select_all(repo.MATCHES)

    groups_a: dict[tuple, set[str]] = defaultdict(set)
    groups_b: dict[tuple, set[str]] = defaultdict(set)
    for vid, row in variants.items():
        groups_a[_key_with_barcode(row)].add(vid)
        groups_b[_key_without_barcode(row)].add(vid)

    def group_sizes(groups, key):
        return len(groups.get(key) or set())

    report = {"A_with_barcode": Counter(), "B_name_and_size": Counter()}
    ambiguous = []
    for match in matches:
        if str(match.get("state")) != "pending":
            continue
        if str(match.get("decision_detail") or "") != "ambiguous_name":
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        # How many own variants does this offer reach at the threshold, and how
        # many DISTINCT groups do they collapse to?
        candidates = [
            variant
            for variant in variants.values()
            if _name_score(variant, theirs) >= RULE_SCORE
        ]
        groups_after_a = {_key_with_barcode(variant) for variant in candidates}
        groups_after_b = {_key_without_barcode(variant) for variant in candidates}
        report["A_with_barcode"]["rows"] += 1
        report["B_name_and_size"]["rows"] += 1
        if len(groups_after_a) == 1:
            report["A_with_barcode"]["resolved"] += 1
        if len(groups_after_b) == 1:
            report["B_name_and_size"]["resolved"] += 1
        ambiguous.append(
            {
                "match_id": str(match.get("id")),
                "ours": ours.get("title"),
                "theirs": theirs.get("title"),
                "candidates": len(candidates),
                "groups_a": len(groups_after_a),
                "groups_b": len(groups_after_b),
            }
        )

    duplicate_groups = [key for key, ids in groups_b.items() if len(ids) > 1 and key[0]]
    differing_barcodes = [
        key
        for key, ids in groups_b.items()
        if len(ids) > 1 and len({str(variants[i].get("gtin") or variants[i].get("barcode") or "") for i in ids}) > 1
    ]
    differing_prices = [
        key
        for key, ids in groups_b.items()
        if len(ids) > 1 and len({variants[i].get("effective_price_lkr") for i in ids}) > 1
    ]

    payload = {
        "ambiguous_rows": len(ambiguous),
        "key_a_name_size_barcode": dict(report["A_with_barcode"]),
        "key_b_name_and_size": dict(report["B_name_and_size"]),
        "duplicate_groups_by_name_and_size": len(duplicate_groups),
        "duplicate_groups_with_differing_barcodes": len(differing_barcodes),
        "duplicate_groups_with_differing_prices": len(differing_prices),
        "differing_price_groups": [
            {
                "name": key[0],
                "size": key[1],
                "variants": [
                    {
                        "id": vid,
                        "sku": variants[vid].get("sku"),
                        "price": variants[vid].get("effective_price_lkr"),
                        "barcode": variants[vid].get("gtin") or variants[vid].get("barcode"),
                    }
                    for vid in sorted(groups_b[key])
                ],
            }
            for key in differing_prices[:15]
        ],
        "examples": ambiguous[:20],
    }
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "duplicate_effect.json"
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({k: v for k, v in payload.items() if k not in ("examples", "differing_price_groups")}, indent=2, ensure_ascii=False))
    print("written", path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
