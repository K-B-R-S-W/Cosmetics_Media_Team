"""CHECKPOINT 11B step 0.1 - baseline and a read-only backup.

Writes a gzipped JSONL backup of product_intel_matches (and the review audit) to
E:/kilo-tmp, then prints the baseline counts the report compares against:
matches by state and decision per store, Strict coverage and the price index.

Read-only: nothing in the database is written.

    python scripts/product_intel_step0_baseline.py
"""

from __future__ import annotations

import gzip
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402
from product_intel.matching import accepts_match  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint11b")


def backup(name: str, rows: list[dict]) -> Path:
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"{name}.jsonl.gz"
    with gzip.open(path, "wt", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, default=str) + "\n")
    return path


def median(values: list[float]) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return ordered[middle]
    return (ordered[middle - 1] + ordered[middle]) / 2


def main() -> int:
    stores = {str(row.get("id")): row for row in repo.list_stores(enabled_only=False)}
    matches = repo.select_all(repo.MATCHES)
    decisions = repo.select_all(repo.REVIEW_DECISIONS)
    variants = repo.select_all(repo.OWN_VARIANTS)
    offers = repo.select_all(repo.OFFERS)

    match_path = backup("product_intel_matches", matches)
    decision_path = backup("product_intel_review_decisions", decisions)
    variant_path = backup("product_intel_own_variants", variants)
    offer_path = backup("product_intel_offers", offers)

    domains = {sid: store.get("domain") for sid, store in stores.items()}

    by_store_state: dict[str, Counter] = defaultdict(Counter)
    by_store_detail: dict[str, Counter] = defaultdict(Counter)
    for match in matches:
        store = domains.get(str(match.get("store_id") or "")) or "?"
        by_store_state[store][str(match.get("state"))] += 1
        by_store_detail[store][
            str(match.get("decision_detail") or match.get("reason") or "?")
        ] += 1

    our_prices = {
        str(row.get("id")): float(row.get("effective_price_lkr") or 0) for row in variants
    }
    offer_by_id = {str(row.get("id")): row for row in offers}
    ratios: dict[str, list[float]] = defaultdict(list)
    covered: dict[str, set[str]] = defaultdict(set)
    for match in matches:
        if not accepts_match(match):
            continue
        store_id = str(match.get("store_id") or "")
        store = domains.get(store_id) or "?"
        covered[store].add(str(match.get("own_variant_id")))
        offer = offer_by_id.get(str(match.get("offer_id")))
        own = our_prices.get(str(match.get("own_variant_id")) or "")
        if (
            offer
            and own
            and str(offer.get("stock_state")) == "in_stock"
            and float(offer.get("effective_price_lkr") or 0) > 0
        ):
            ratios[store].append(float(offer["effective_price_lkr"]) / own)

    payload = {
        "total_matches": len(matches),
        "states": dict(Counter(str(row.get("state")) for row in matches)),
        "by_store_state": {key: dict(value) for key, value in sorted(by_store_state.items())},
        "by_store_detail": {key: dict(value) for key, value in sorted(by_store_detail.items())},
        "verified_by_method": dict(
            Counter(
                "barcode"
                if str(row.get("confidence")) == "barcode_verified"
                else "rule"
                if str(row.get("system_rule") or "") == "name_confirmed"
                else "reviewer"
                for row in matches
                if accepts_match(row)
            )
        ),
        "own_variants": len(variants),
        "own_variants_without_structured_size": sum(
            1
            for row in variants
            if row.get("size_value") in (None, "") or not row.get("size_unit")
        ),
        "offers": len(offers),
        "offers_without_size": sum(1 for row in offers if row.get("size_value") in (None, "")),
        "coverage": {
            store: {
                "verified_records": len(covered.get(store, set())),
                "pct_of_own": round(100 * len(covered.get(store, set())) / max(1, len(variants)), 1),
                "price_index_median": (
                    round(100 * median(ratios[store]), 1) if ratios.get(store) else None
                ),
                "samples": len(ratios.get(store, [])),
            }
            for store in sorted(set(covered) | set(ratios))
        },
        "backups": {
            "matches": str(match_path),
            "decisions": str(decision_path),
            "own_variants": str(variant_path),
            "offers": str(offer_path),
        },
    }
    print(json.dumps(payload, indent=2, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
