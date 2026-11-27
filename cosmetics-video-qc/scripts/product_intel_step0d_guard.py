"""0d.3 guard: the before/after table and the three STOP conditions.

Captures, for each tranche:
  * accepted / pending / rejected, own products covered, price index + sample;
  * per store and per rule;
  * the 30-product price stability comparison (unaffected products must not move);
  * whether any human-decided row, any equal-barcode accepted match, or an
    unaffected product's price changed.

It writes its snapshot to a named JSON file, so the same script measures
"before" and "after" and the comparison is like for like.

    python scripts/product_intel_step0d_guard.py --label before_A
    python scripts/product_intel_step0d_guard.py --label after_A --compare before_A
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402
from product_intel.matching import accepts_match  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint11b4")


def snapshot() -> dict:
    stores = {str(r.get("id")): r for r in repo.list_stores(enabled_only=False)}
    domains = {sid: r.get("domain") for sid, r in stores.items()}
    variants = {str(r.get("id")): r for r in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(r.get("id")): r for r in repo.select_all(repo.OFFERS)}
    matches = repo.select_all(repo.MATCHES)

    states = Counter(str(m.get("state") or "") for m in matches)
    per_store: dict[str, Counter] = defaultdict(Counter)
    per_rule: Counter = Counter()
    for match in matches:
        domain = domains.get(str(match.get("store_id"))) or "?"
        per_store[domain][str(match.get("state") or "")] += 1
        if str(match.get("state")) == "accepted":
            per_rule[str(match.get("decision_detail") or match.get("system_rule") or "?")] += 1

    accepted = [m for m in matches if accepts_match(m)]
    covered = {str(m.get("own_variant_id")) for m in accepted}
    ratios = []
    for match in accepted:
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if str(theirs.get("stock_state")) != "in_stock":
            continue
        ours_price = float((variants.get(str(match.get("own_variant_id"))) or {}).get("effective_price_lkr") or 0)
        their_price = float(theirs.get("effective_price_lkr") or 0)
        if ours_price and their_price:
            ratios.append(their_price / ours_price)

    # The 30-product stability set: accepted pairs that are NOT candidates for
    # any rule in this checkpoint, compared by product title so the set is
    # stable across tranches.
    stable_candidates = []
    for match in accepted:
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        detail = str(match.get("decision_detail") or "")
        if detail in (
            "exact_name",
            "edition_tie",
            "size_not_stated_name_match",
            "edition_match_different_barcode",
            "descriptor_match",
        ):
            continue
        stable_candidates.append(
            {
                "ours": ours.get("title"),
                "our_price": float(ours.get("effective_price_lkr") or 0),
                "theirs": theirs.get("title"),
                "their_price": float(theirs.get("effective_price_lkr") or 0),
                "stock": theirs.get("stock_state"),
            }
        )
    stable = sorted(stable_candidates, key=lambda r: str(r["ours"]))[:30]

    return {
        "states": dict(states),
        "accepted": states.get("accepted", 0),
        "pending": states.get("pending", 0),
        "rejected": states.get("rejected", 0),
        "own_products_covered": len(covered),
        "price_index": round(100 * statistics.median(ratios), 2) if ratios else None,
        "price_index_samples": len(ratios),
        "per_store": {domain: dict(counts) for domain, counts in sorted(per_store.items())},
        "per_rule_accepted": dict(per_rule.most_common()),
        "human_decided": [
            {
                "match_id": str(m.get("id")),
                "state": m.get("state"),
                "decision_detail": m.get("decision_detail"),
                "reviewed_by": str(m.get("reviewed_by") or ""),
            }
            for m in matches
            if m.get("reviewed_by")
        ],
        "equal_barcode_accepted": sorted(
            str(m.get("id"))
            for m in matches
            if str(m.get("state")) == "accepted"
            and str(((m.get("evidence") or {}).get("barcode") or {}).get("ours") or "")
            and str(((m.get("evidence") or {}).get("barcode") or {}).get("ours"))
            == str(((m.get("evidence") or {}).get("barcode") or {}).get("theirs"))
        ),
        "stable_30": stable,
    }


def compare(before: dict, after: dict) -> dict:
    human_before = {(row["match_id"], row["state"], row["decision_detail"]) for row in before["human_decided"]}
    human_after = {(row["match_id"], row["state"], row["decision_detail"]) for row in after["human_decided"]}
    changed_human = sorted(human_before ^ human_after)

    equal_before = set(before["equal_barcode_accepted"])
    equal_after = set(after["equal_barcode_accepted"])
    lost_equal = sorted(equal_before - equal_after)

    stable_before = {(row["ours"], row["theirs"]): (row["our_price"], row["their_price"]) for row in before["stable_30"]}
    stable_after = {(row["ours"], row["theirs"]): (row["our_price"], row["their_price"]) for row in after["stable_30"]}
    changed_prices = [
        {"pair": key, "before": stable_before[key], "after": stable_after[key]}
        for key in stable_before
        if key in stable_after and stable_before[key] != stable_after[key]
    ]

    stop = bool(changed_human) or bool(lost_equal) or bool(changed_prices)
    return {
        "stop": stop,
        "human_rows_changed": changed_human,
        "equal_barcode_accepts_lost": lost_equal,
        "unaffected_price_changes": changed_prices,
        "state_delta": {
            "accepted": after["accepted"] - before["accepted"],
            "pending": after["pending"] - before["pending"],
            "rejected": after["rejected"] - before["rejected"],
            "own_products_covered": after["own_products_covered"] - before["own_products_covered"],
            "price_index": (
                None
                if before["price_index"] is None or after["price_index"] is None
                else round(after["price_index"] - before["price_index"], 2)
            ),
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--label", required=True)
    parser.add_argument("--compare", default=None)
    args = parser.parse_args()

    OUT.mkdir(parents=True, exist_ok=True)
    current = snapshot()
    path = OUT / f"guard_{args.label}.json"
    path.write_text(json.dumps(current, indent=2, default=str), encoding="utf-8")

    payload = {
        "label": args.label,
        "states": {k: current[k] for k in ("accepted", "pending", "rejected", "own_products_covered")},
        "price_index": current["price_index"],
        "price_index_samples": current["price_index_samples"],
        "per_rule_accepted": current["per_rule_accepted"],
        "snapshot": str(path),
    }
    if args.compare:
        before_path = OUT / f"guard_{args.compare}.json"
        before = json.loads(before_path.read_text(encoding="utf-8"))
        payload["compared_to"] = args.compare
        payload["comparison"] = compare(before, current)
    print(json.dumps(payload, indent=2, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
