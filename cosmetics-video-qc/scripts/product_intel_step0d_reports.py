"""0d.6/0d.7/0d.8: the remaining CHECKPOINT 11B-4 reports.

READ ONLY.

  0d.6  the ambiguous-queue causes with the duplicate own variants listed
  0d.7  the edition-badge data check and the 30-product price stability check
  0d.8  golden_set_v4.csv (20 descriptor/edition + 20 tolerance matches)
"""

from __future__ import annotations

import csv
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
    accepts_match,
    exact_name_key,
    size_text,
    size_tolerance_used,
)

OUT = Path("E:/kilo-tmp/checkpoint11b4")


def main() -> int:
    experiments.set_flags(
        unit_label_rule="label_noise",
        title_normalisation="v2",
        bundle_set_rule=True,
        edition_match_rule=True,
        descriptor_match_rule=True,
    )
    stores = {str(r.get("id")): r for r in repo.list_stores(enabled_only=False)}
    domains = {sid: r.get("domain") for sid, r in stores.items()}
    variants = {str(r.get("id")): r for r in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(r.get("id")): r for r in repo.select_all(repo.OFFERS)}
    matches = repo.select_all(repo.MATCHES)

    # ---------------------------------------------------------------- 0d.6
    own_by_name: dict[str, list[dict]] = defaultdict(list)
    for row in variants.values():
        key = exact_name_key(row)
        if key:
            own_by_name[key].append(row)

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
        same_name = own_by_name.get(exact_name_key(ours)) or []
        sizes = sorted({size_text(row) for row in same_name})
        if len(sizes) > 1 and len(same_name) > 1:
            cause = "several_own_variants_different_sizes"
        elif len(same_name) > 1:
            cause = "duplicate_own_variants_same_name_and_size"
        else:
            cause = "one_offer_maps_to_several_own_variants"
        ambiguous.append(
            {
                "store": domains.get(str(match.get("store_id"))) or "?",
                "ours": ours.get("title"),
                "theirs": theirs.get("title"),
                "our_size": size_text(ours),
                "their_size": size_text(theirs),
                "cause": cause,
                "own_variants_with_this_name": len(same_name),
                "own_variant_sizes": sizes,
                "own_variant_ids": [str(row.get("id")) for row in same_name],
                "own_variant_titles": [row.get("title") for row in same_name],
            }
        )
    causes = Counter(row["cause"] for row in ambiguous)

    duplicate_groups = {
        key: [
            {
                "id": str(row.get("id")),
                "title": row.get("title"),
                "size": size_text(row),
                "gtin": row.get("gtin"),
                "sku": row.get("sku"),
                "price": row.get("effective_price_lkr"),
            }
            for row in rows_
        ]
        for key, rows_ in own_by_name.items()
        if len(rows_) > 1 and len({size_text(row) for row in rows_}) == 1
    }

    # ---------------------------------------------------------------- 0d.7
    edition_rows = []
    per_own: Counter = Counter()
    for match in matches:
        if not accepts_match(match):
            continue
        if str(match.get("decision_detail")) != "edition_match_different_barcode":
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        per_own[str(ours.get("id"))] += 1
        edition_rows.append(
            {
                "store": domains.get(str(match.get("store_id"))) or "?",
                "ours": ours.get("title"),
                "theirs": theirs.get("title"),
                "our_size": size_text(ours),
                "their_size": size_text(theirs),
                "our_price": float(ours.get("effective_price_lkr") or 0) or None,
                "their_price": float(theirs.get("effective_price_lkr") or 0) or None,
                "price_used": "cheapest verified in-stock offer per own variant",
                "edition": str(ours.get("country_edition") or "not stated"),
            }
        )

    # Price stability for 30 unaffected products: accepted rows whose rule is
    # not one of this checkpoint's, so nothing in 0d touched them.
    unaffected = []
    for match in matches:
        if not accepts_match(match):
            continue
        detail = str(match.get("decision_detail") or "")
        if detail in (
            "exact_name",
            "edition_tie",
            "size_not_stated_name_match",
            "edition_match_different_barcode",
            "descriptor_match",
        ):
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        our_price = float(ours.get("effective_price_lkr") or 0)
        their_price = float(theirs.get("effective_price_lkr") or 0)
        unaffected.append(
            {
                "ours": ours.get("title"),
                "our_price": our_price,
                "theirs": theirs.get("title"),
                "their_price": their_price,
                "gap_pct": round((their_price - our_price) / our_price * 100, 1)
                if our_price and their_price
                else None,
            }
        )
    unaffected = sorted(unaffected, key=lambda row: str(row["ours"]))[:30]

    # ---------------------------------------------------------------- 0d.8
    groups: dict[str, list[dict]] = defaultdict(list)
    seen: set[tuple[str, str, str]] = set()
    for match in matches:
        if not accepts_match(match):
            continue
        detail = str(match.get("decision_detail") or "")
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        tolerance = size_tolerance_used(ours, theirs)
        group = None
        if detail in ("edition_match_different_barcode", "descriptor_match"):
            group = "descriptor_or_edition"
        elif tolerance:
            # The owner asked for 20 tolerance matches. Only a handful combine a
            # tolerance with a differing barcode, because most tolerance pairs
            # are barcode-equal, so the group covers every accepted row where
            # the tolerance was actually used; the rule column says which.
            group = "tolerance_match"
        if not group:
            continue
        store = domains.get(str(match.get("store_id"))) or "?"
        key = (store, str(ours.get("title")), str(theirs.get("title")))
        if key in seen:
            continue
        seen.add(key)
        barcode = (match.get("evidence") or {}).get("barcode") or {}
        our_price = float(ours.get("effective_price_lkr") or 0)
        their_price = float(theirs.get("effective_price_lkr") or 0)
        groups[group].append(
            {
                "group": group,
                "store": store,
                "our_title": ours.get("title"),
                "our_size": size_text(ours),
                "our_price": our_price or None,
                "their_title": theirs.get("title"),
                "their_size": size_text(theirs),
                "their_price": their_price or None,
                "gap_pct": round((their_price - our_price) / our_price * 100, 1)
                if our_price and their_price
                else None,
                "our_barcode": barcode.get("ours") or None,
                "their_barcode": barcode.get("theirs") or None,
                "our_url": ours.get("source_url") or None,
                "their_url": theirs.get("source_url") or None,
                "rule": detail,
                "size_tolerance_pct": tolerance,
                "state": match.get("state"),
                "correct?": "",
            }
        )
    golden = []
    for group in ("descriptor_or_edition", "tolerance_match"):
        golden.extend(groups.get(group, [])[:20])
    golden_path = OUT / "golden_set_v4.csv"
    if golden:
        with golden_path.open("w", encoding="utf-8-sig", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=list(golden[0].keys()))
            writer.writeheader()
            writer.writerows(golden)

    payload = {
        "0d6_ambiguous": {
            "count": len(ambiguous),
            "causes": dict(causes),
            "proposals": {
                "several_own_variants_different_sizes": {
                    "fix": "none safe; the offer names no size that distinguishes them",
                    "would_resolve": 0,
                },
                "duplicate_own_variants_same_name_and_size": {
                    "fix": "deduplicate our own catalogue (the duplicate list is below)",
                    "would_resolve": causes.get("duplicate_own_variants_same_name_and_size", 0),
                },
                "one_offer_maps_to_several_own_variants": {
                    "fix": "needs a human, or a finer own-side title",
                    "would_resolve": 0,
                },
            },
            "duplicate_own_groups": duplicate_groups,
            "examples": ambiguous[:30],
        },
        "0d7_edition": {
            "edition_matches": len(edition_rows),
            "own_variants_with_more_than_one_edition_match": sum(
                1 for count in per_own.values() if count > 1
            ),
            "examples": edition_rows[:10],
            "price_stability_30": {
                "products": len(unaffected),
                "rows": unaffected,
            },
        },
        "0d8_golden": {
            "path": str(golden_path) if golden else None,
            "rows": len(golden),
            "by_group": {group: len(rows_) for group, rows_ in groups.items()},
        },
    }
    path = OUT / "reports.json"
    path.write_text(json.dumps(payload, indent=2, default=str, ensure_ascii=False), encoding="utf-8")
    print(
        json.dumps(
            {
                "ambiguous": len(ambiguous),
                "causes": dict(causes),
                "duplicate_own_groups": len(duplicate_groups),
                "edition_matches": len(edition_rows),
                "own_multi_edition": payload["0d7_edition"][
                    "own_variants_with_more_than_one_edition_match"
                ],
                "unaffected_products": len(unaffected),
                "golden_rows": len(golden),
                "golden_by_group": payload["0d8_golden"]["by_group"],
                "written": str(path),
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
