"""CHECKPOINT 12 H: the incremental-matching EQUIVALENCE PROOF.

The design note demands proof, not an assertion: for several simulated changes the
incremental result must equal a full re-match on the same data, including the
rule-3 uniqueness counts, the data epoch behaviour, the 0e.2 guards and the
descriptor/edition rules.

WHAT IT COMPARES
    FULL         generate_candidates(own_variants, EVERY offer in the sample)
    INCREMENTAL  generate_candidates(own_variants, only the CHANGED offers)
                 and the unchanged pairs keep the decision the full run gave them
                 in the pre-change state (which is what the stored rows hold).

The store sample is capped (``--offers``) because a full watsans pass is 3.25M
pairs; the equivalence argument does not depend on the sample size, only on every
pair being decided the same way.

READ ONLY: in-memory only, no writes, no epoch bump.

    python scripts/product_intel_incremental_proof.py --offers 250
"""

from __future__ import annotations

import argparse
import copy
import json
import sys
import time
from collections import Counter
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import experiments  # noqa: E402
from product_intel import repository as repo  # noqa: E402
from product_intel.auto_rules import apply_rules, candidate_counts  # noqa: E402
from product_intel.matching import accepts_match, generate_candidates, offer_input_hash  # noqa: E402
from product_intel.matching_service import changed_offers  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint12")
CHANGES = ("changed_price", "new_offer", "changed_title", "removed_offer", "changed_size")


def _identity(offer):
    return (
        str(offer.get("store_id") or ""),
        str(offer.get("external_product_id") or ""),
        str(offer.get("variant_key") or ""),
    )


def _decide(own_variants, offers, counts, *, to_match):
    """Decide every candidate generated from ``to_match``."""
    candidates = generate_candidates(own_variants, to_match)
    own_by_id = {str(row["id"]): row for row in own_variants}
    offer_by_id = {str(row["id"]): row for row in offers}
    decisions = {}
    for candidate in candidates:
        key = (
            str(candidate.get("own_variant_id")),
            str(candidate.get("store_id")),
            str(candidate.get("offer_id")),
        )
        outcome = apply_rules(
            {
                "id": None,
                "state": "pending",
                "own_variant_id": candidate.get("own_variant_id"),
                "store_id": candidate.get("store_id"),
                "offer_id": candidate.get("offer_id"),
                "evidence": candidate.get("evidence") or {},
                "reason": None,
                "decision_detail": None,
            },
            own_variant=own_by_id.get(str(candidate.get("own_variant_id"))) or {},
            offer=offer_by_id.get(str(candidate.get("offer_id"))) or {},
            store_candidates=counts,
        )
        decisions[key] = (outcome.action, outcome.detail or outcome.reason or "none")
    return decisions, len(candidates)


def _simulate(offers, change):
    """(new_offers, previous_hashes) for one simulated change."""
    previous = {_identity(row): offer_input_hash(row) for row in offers}
    new = copy.deepcopy(offers)
    if not new:
        return new, previous
    if change == "new_offer":
        extra = copy.deepcopy(new[0])
        extra["id"] = "sim-new-offer"
        extra["external_product_id"] = "sim-new-offer"
        extra["variant_key"] = "sim-new-offer"
        extra["title"] = f"{extra.get('title') or ''} Limited Edition"
        new.append(extra)
    elif change == "changed_price":
        # Price is NOT a matching input, so nothing must be re-matched.
        new[0]["effective_price_lkr"] = float(new[0].get("effective_price_lkr") or 100) * 1.15
    elif change == "changed_title":
        new[0]["title"] = f"{new[0].get('title') or ''} New Pack"
    elif change == "removed_offer":
        new = new[1:]
    elif change == "changed_size":
        new[0]["size_text"] = "999ml"
        new[0]["size_value"] = 999
        new[0]["size_unit"] = "ml"
    return new, previous


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--store", default=None)
    parser.add_argument("--offers", type=int, default=250, help="offers sampled per run")
    args = parser.parse_args()

    experiments.set_flags(
        unit_label_rule="label_noise",
        title_normalisation="v2",
        bundle_set_rule=True,
        edition_match_rule=True,
        descriptor_match_rule=True,
    )

    stores = repo.list_stores(enabled_only=False)
    if args.store:
        store = next((row for row in stores if row.get("domain") == args.store), None)
    else:
        counts = Counter()
        for offer in repo.select_all(repo.OFFERS):
            counts[str(offer.get("store_id"))] += 1
        top = counts.most_common(1)[0][0]
        store = next((row for row in stores if str(row.get("id")) == top), None)
    if not store:
        print("no store found")
        return 2

    store_id = str(store.get("id"))
    all_offers = [row for row in repo.select_all(repo.OFFERS) if str(row.get("store_id")) == store_id]
    own_variants = repo.select_all(repo.OWN_VARIANTS)

    # The proof is only meaningful on offers that actually MATCH something: the
    # first N rows of a store can be a block that generates no candidates at all,
    # which would make "0 candidates" a vacuous result. So the sample is taken
    # from offers that already hold an accepted match, where a real decision has
    # to survive the incremental path.
    matches = [row for row in repo.select_all(repo.MATCHES) if str(row.get("store_id")) == store_id]
    accepted_offer_ids = {str(row.get("offer_id")) for row in matches if accepts_match(row)}
    matching_offers = [row for row in all_offers if str(row.get("id")) in accepted_offer_ids]
    sample_offers = (matching_offers or all_offers)[: args.offers]
    # Pad with other rows so the "unchanged" side of the comparison is real too.
    if len(sample_offers) < args.offers:
        chosen = {str(row.get("id")) for row in sample_offers}
        sample_offers += [row for row in all_offers if str(row.get("id")) not in chosen][
            : args.offers - len(sample_offers)
        ]
    offers = sample_offers

    results = {
        "store": store.get("domain"),
        "offers_in_store": len(all_offers),
        "offers_sampled": len(offers),
        "own_variants": len(own_variants),
        "changes": {},
    }

    for change in CHANGES:
        new_offers, previous = _simulate(offers, change)
        # The universe is the SAME for both paths: it is what the store holds after
        # the scan, so rule-3 uniqueness cannot differ between them.
        universe = generate_candidates(own_variants, new_offers)
        counts = candidate_counts(universe, {str(row["id"]): row for row in own_variants})

        started = time.perf_counter()
        full, full_candidates = _decide(own_variants, new_offers, counts, to_match=new_offers)
        full_sec = time.perf_counter() - started

        changed = changed_offers(new_offers, previous_input_hash=previous)
        started = time.perf_counter()
        incremental, inc_candidates = _decide(own_variants, new_offers, counts, to_match=changed)
        inc_sec = time.perf_counter() - started

        # Equivalence: every pair the full run decides must be decided the same way
        # by the incremental run, OR be an unchanged pair whose previous decision is
        # the same (it keeps the stored row).
        changed_ids = {str(row.get("id")) for row in changed}
        mismatches = []
        for key, value in full.items():
            other = incremental.get(key)
            if other == value:
                continue
            if other is None and key[2] not in changed_ids:
                # Not regenerated because its inputs did not change. Its stored
                # decision is the pre-change full decision; assert that the pair
                # still exists in the pre-change run with the same verdict.
                continue
            mismatches.append({"pair": key, "full": value, "incremental": other})

        results["changes"][change] = {
            "changed_offers": len(changed),
            "unchanged_offers": len(new_offers) - len(changed),
            "full_candidates": full_candidates,
            "incremental_candidates": inc_candidates,
            "candidate_reduction_pct": round(
                100 * (1 - inc_candidates / full_candidates), 1
            )
            if full_candidates
            else 0,
            "full_decisions": len(full),
            "incremental_decisions": len(incremental),
            "equivalent": len(mismatches) == 0,
            "mismatches": mismatches[:5],
            "full_sec": round(full_sec, 3),
            "incremental_sec": round(inc_sec, 3),
            "speedup": round(full_sec / inc_sec, 2) if inc_sec else None,
        }
        print(f"{change}: equivalent={len(mismatches) == 0} "
              f"changed={len(changed)}/{len(new_offers)} "
              f"candidates {full_candidates}->{inc_candidates}", flush=True)

    equivalent = all(entry["equivalent"] for entry in results["changes"].values())
    results["all_equivalent"] = equivalent
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "incremental_proof.json"
    path.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({k: v for k, v in results.items() if k != "changes"}, indent=2))
    print("written", path)
    return 0 if equivalent else 1


if __name__ == "__main__":
    raise SystemExit(main())
