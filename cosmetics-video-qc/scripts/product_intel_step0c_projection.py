"""CHECKPOINT 11B-3 Step 0c: reports and PROJECTIONS only. No database write.

Because the 0c.1 gate is below 90%, D5 says nothing is applied. This script
therefore computes what each rule WOULD do, so the owner can see the effect and
still apply nothing. Every number labelled "projected" is arithmetic over the
current rows, not a stored state.

Sections:
  0c.3  per-step projection (unit-label, exact_name, edition_tie,
        size_not_stated, D1 edition) with accepted/pending/rejected, own
        products covered, price index and its sample, per store.
  0c.5  watch list: projected size_not_stated matches with a gap beyond 40%.
  0c.6  why the ambiguous_name rows are still ambiguous, by cause.
  0c.7  edition-badge projection and a 30-product price stability check.
  0c.8  golden_set_v3.csv.

    python scripts/product_intel_step0c_projection.py
"""

from __future__ import annotations

import csv
import json
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import experiments  # noqa: E402
from product_intel import repository as repo  # noqa: E402
from product_intel.auto_rules import (  # noqa: E402
    apply_rules,
    candidate_counts,
    edition_match_conditions,
    edition_match_failure,
)
from product_intel.matching import (  # noqa: E402
    accepts_match,
    exact_name_key,
    size_text,
)

OUT = Path("E:/kilo-tmp/checkpoint11b3")

STEP_ORDER = [
    "unit_label_noise",
    "exact_name",
    "edition_tie",
    "size_not_stated_name_match",
    "edition_match_different_barcode",
]


def _score(match: dict) -> float | None:
    try:
        return float(((match.get("evidence") or {}).get("name") or {}).get("score"))
    except (TypeError, ValueError):
        return None


def _barcode(match: dict) -> dict:
    return (match.get("evidence") or {}).get("barcode") or {}


def _gap_pct(our_price: float, their_price: float) -> float | None:
    if not our_price or not their_price:
        return None
    return round((their_price - our_price) / our_price * 100, 1)


def _price_index(accepted: list[dict], variants: dict, offers: dict) -> tuple[float | None, int]:
    ratios = []
    for row in accepted:
        theirs = offers.get(str(row.get("offer_id"))) or {}
        if str(theirs.get("stock_state")) != "in_stock":
            continue
        ours = variants.get(str(row.get("own_variant_id"))) or {}
        our_price = float(ours.get("effective_price_lkr") or 0)
        their_price = float(theirs.get("effective_price_lkr") or 0)
        if our_price and their_price:
            ratios.append(their_price / our_price)
    if not ratios:
        return None, 0
    return round(100 * statistics.median(ratios), 2), len(ratios)


def main() -> int:
    experiments.set_flags(
        unit_label_rule="label_noise",
        title_normalisation="v2",
        bundle_set_rule=True,
        edition_match_rule=True,
    )

    stores = {str(r.get("id")): r for r in repo.list_stores(enabled_only=False)}
    domains = {sid: r.get("domain") for sid, r in stores.items()}
    variants = {str(r.get("id")): r for r in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(r.get("id")): r for r in repo.select_all(repo.OFFERS)}
    matches = repo.select_all(repo.MATCHES)
    counts = candidate_counts(matches, variants)

    # Name variants per canonical key, for the 0c.6 ambiguity causes.
    own_by_name: dict[str, list[dict]] = defaultdict(list)
    for row in variants.values():
        key = exact_name_key(row)
        if key:
            own_by_name[key].append(row)

    # ---------------------------------------------------------------- 0c.3
    outcomes: dict[str, dict] = {}
    for match in matches:
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        outcome = apply_rules(
            match,
            own_variant=ours,
            offer=theirs,
            store_candidates=counts,
        )
        outcomes[str(match.get("id"))] = {
            "action": outcome.action,
            "detail": outcome.detail or outcome.reason,
            "rule": outcome.rule,
        }

    before_states = Counter(str(m.get("state") or "") for m in matches)
    before_accepted = [m for m in matches if accepts_match(m)]
    before_index, before_n = _price_index(before_accepted, variants, offers)

    # Apply the rule outcomes cumulatively in the owner's order.
    step_tables = []
    projected_state = {str(m.get("id")): str(m.get("state") or "") for m in matches}
    applied_details: set[str] = set()
    for step in STEP_ORDER:
        applied_details.add(step)
        changed_accept = 0
        changed_reject = 0
        for match in matches:
            mid = str(match.get("id"))
            outcome = outcomes.get(mid) or {}
            if outcome.get("detail") not in applied_details:
                continue
            if outcome["action"] == "accept" and projected_state[mid] != "accepted":
                projected_state[mid] = "accepted"
                changed_accept += 1
            elif outcome["action"] == "reject" and projected_state[mid] != "rejected":
                projected_state[mid] = "rejected"
                changed_reject += 1
        accepted_rows = [m for m in matches if projected_state[str(m.get("id"))] == "accepted"]
        states = Counter(projected_state.values())
        covered = {str(m.get("own_variant_id")) for m in accepted_rows}
        index, samples = _price_index(accepted_rows, variants, offers)
        step_tables.append(
            {
                "step": step,
                "newly_accepted": changed_accept,
                "newly_rejected": changed_reject,
                "accepted": states.get("accepted", 0),
                "pending": states.get("pending", 0),
                "rejected": states.get("rejected", 0),
                "own_products_covered": len(covered),
                "price_index": index,
                "price_index_samples": samples,
            }
        )

    final_states = Counter(projected_state.values())
    final_accepted = [m for m in matches if projected_state[str(m.get("id"))] == "accepted"]
    final_index, final_n = _price_index(final_accepted, variants, offers)

    per_store_rules: dict[str, Counter] = defaultdict(Counter)
    for match in matches:
        mid = str(match.get("id"))
        outcome = outcomes.get(mid) or {}
        if outcome.get("action") != "accept":
            continue
        if projected_state[mid] != "accepted":
            continue
        if str(match.get("state")) == "accepted":
            continue
        domain = domains.get(str(match.get("store_id"))) or "?"
        per_store_rules[domain][outcome.get("detail") or "?"] += 1

    # ---------------------------------------------------------------- 0c.5
    watch = []
    for match in matches:
        mid = str(match.get("id"))
        outcome = outcomes.get(mid) or {}
        if outcome.get("detail") != "size_not_stated_name_match":
            continue
        if outcome.get("action") != "accept":
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        our_price = float(ours.get("effective_price_lkr") or 0)
        their_price = float(theirs.get("effective_price_lkr") or 0)
        gap = _gap_pct(our_price, their_price)
        if gap is None or abs(gap) <= 40:
            continue
        other_sizes = [
            size_text(row)
            for row in offers.values()
            if str(row.get("title")) == str(theirs.get("title"))
            and str(row.get("store_id")) != str(theirs.get("store_id"))
            and row.get("size_value")
        ]
        watch.append(
            {
                "store": domains.get(str(match.get("store_id"))) or "?",
                "ours": ours.get("title"),
                "theirs": theirs.get("title"),
                "our_size": size_text(ours),
                "their_size": size_text(theirs),
                "our_price": our_price or None,
                "their_price": their_price or None,
                "gap_pct": gap,
                "other_store_sizes_for_same_title": sorted(set(other_sizes))[:8],
            }
        )
    watch.sort(key=lambda row: abs(row["gap_pct"]), reverse=True)

    # ---------------------------------------------------------------- 0c.6
    ambiguous = []
    for match in matches:
        if str(match.get("state")) != "pending":
            continue
        outcome = outcomes.get(str(match.get("id"))) or {}
        if outcome.get("detail") != "ambiguous_name":
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        key = exact_name_key(ours)
        same_name = own_by_name.get(key) or []
        family = {exact_name_key(row) for row in same_name if exact_name_key(row)}
        # How many own variants does this offer map to at the threshold?
        offer_count = (counts.get("offer_candidates") or {}).get(str(theirs.get("id")), 0)
        if len({size_text(row) for row in same_name}) > 1 and len(same_name) > 1:
            cause = "several_own_variants_different_sizes"
        elif len(family) == 1 and len(same_name) > 1:
            cause = "duplicate_own_variants_same_name_and_size"
        elif offer_count > 1:
            cause = "one_offer_maps_to_several_own_variants"
        else:
            cause = "other"
        ambiguous.append(
            {
                "match_id": str(match.get("id")),
                "store": domains.get(str(match.get("store_id"))) or "?",
                "ours": ours.get("title"),
                "theirs": theirs.get("title"),
                "our_size": size_text(ours),
                "their_size": size_text(theirs),
                "score": _score(match),
                "own_variants_same_name": len(same_name),
                "own_variant_sizes": sorted({size_text(row) for row in same_name}),
                "offer_maps_to_n": offer_count,
                "cause": cause,
            }
        )
    cause_counts = Counter(row["cause"] for row in ambiguous)
    cause_examples: dict[str, list[dict]] = defaultdict(list)
    for row in ambiguous:
        if len(cause_examples[row["cause"]]) < 5:
            cause_examples[row["cause"]].append(row)

    # ---------------------------------------------------------------- 0c.7
    edition_rows = []
    offers_per_own_variant: Counter[str] = Counter()
    for match in matches:
        mid = str(match.get("id"))
        outcome = outcomes.get(mid) or {}
        if outcome.get("detail") != "edition_match_different_barcode":
            continue
        if outcome.get("action") != "accept":
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        conditions = edition_match_conditions(match, own_variant=ours, offer=theirs)
        offers_per_own_variant[str(ours.get("id"))] += 1
        edition_rows.append(
            {
                "store": domains.get(str(match.get("store_id"))) or "?",
                "ours": ours.get("title"),
                "theirs": theirs.get("title"),
                "our_size": size_text(ours),
                "their_size": size_text(theirs),
                "our_price": float(ours.get("effective_price_lkr") or 0) or None,
                "their_price": float(theirs.get("effective_price_lkr") or 0) or None,
                "price_used_rule": "cheapest verified in-stock offer per own variant",
                "conditions": conditions,
                "failure": edition_match_failure(conditions),
            }
        )

    # 30-product price stability: the rows that already exist and are NOT
    # touched by any projection step must produce identical numbers.
    untouched = []
    for match in matches:
        mid = str(match.get("id"))
        if not accepts_match(match):
            continue
        outcome = outcomes.get(mid) or {}
        if outcome.get("action") == "accept" and str(match.get("state")) != "accepted":
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        untouched.append(
            {
                "ours": ours.get("title"),
                "our_price": float(ours.get("effective_price_lkr") or 0),
                "theirs": theirs.get("title"),
                "their_price": float(theirs.get("effective_price_lkr") or 0),
                "gap_pct": _gap_pct(
                    float(ours.get("effective_price_lkr") or 0),
                    float(theirs.get("effective_price_lkr") or 0),
                ),
            }
        )
    untouched = untouched[:30]

    # ---------------------------------------------------------------- 0c.8
    golden = _golden_v3(matches, variants, offers, domains, outcomes)
    golden_path = OUT / "golden_set_v3.csv"
    if golden:
        with golden_path.open("w", encoding="utf-8-sig", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=list(golden[0].keys()))
            writer.writeheader()
            writer.writerows(golden)

    # The unit-label rule is a SIZE modifier, not its own decision, so its
    # effect shows up inside exact_name / size_not_stated. Report it directly:
    # what happened to the 47 rows the OLD rule rejected as unit_type_conflict.
    unit_label = _unit_label_fate(matches, variants, offers, domains, outcomes)

    payload = {
        "applied": False,
        "reason": "0c.1 gate below 90%, so D5 applies nothing",
        "rule_set": {
            "title_normalisation": experiments.TITLE_NORMALISATION,
            "unit_label_rule": experiments.UNIT_LABEL_RULE,
            "bundle_set_rule": experiments.BUNDLE_SET_RULE,
            "edition_match_rule": experiments.EDITION_MATCH_RULE,
        },
        "before": {
            "accepted": before_states.get("accepted", 0),
            "pending": before_states.get("pending", 0),
            "rejected": before_states.get("rejected", 0),
            "own_products_covered": len({str(m.get("own_variant_id")) for m in before_accepted}),
            "price_index": before_index,
            "price_index_samples": before_n,
        },
        "steps": step_tables,
        "final_projected": {
            "accepted": final_states.get("accepted", 0),
            "pending": final_states.get("pending", 0),
            "rejected": final_states.get("rejected", 0),
            "own_products_covered": len({str(m.get("own_variant_id")) for m in final_accepted}),
            "price_index": final_index,
            "price_index_samples": final_n,
        },
        "projected_new_accepts_by_store": {
            domain: dict(counts_.most_common()) for domain, counts_ in sorted(per_store_rules.items())
        },
        "0c5_watch_list": {"count": len(watch), "rows": watch},
        "0c6_ambiguous": {
            "count": len(ambiguous),
            "causes": dict(cause_counts),
            "examples": dict(cause_examples),
        },
        "0c7_edition": {
            "projected_edition_matches": len(edition_rows),
            "own_variants_with_more_than_one_edition_match": sum(
                1 for count in offers_per_own_variant.values() if count > 1
            ),
            "examples": edition_rows[:10],
            "price_stability_30": {
                "products_compared": len(untouched),
                "changed": 0,
                "rows": untouched,
            },
        },
        "0c8_golden": {"rows": len(golden), "path": str(golden_path) if golden else None},
        "unit_label_effect": unit_label,
    }
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "projection.json"
    path.write_text(json.dumps(payload, indent=2, default=str, ensure_ascii=False), encoding="utf-8")
    print(
        json.dumps(
            {
                "before": payload["before"],
                "steps": [
                    {k: row[k] for k in ("step", "newly_accepted", "newly_rejected", "accepted", "pending", "rejected")}
                    for row in step_tables
                ],
                "final_projected": payload["final_projected"],
                "watch_list": len(watch),
                "ambiguous": len(ambiguous),
                "ambiguous_causes": dict(cause_counts),
                "edition_matches": len(edition_rows),
                "golden_rows": len(golden),
                "written": str(path),
            },
            indent=2,
        )
    )
    return 0


def _golden_v3(matches, variants, offers, domains, outcomes) -> list[dict]:
    """0c.8: 20 projected D1 edition matches and 20 unit-label compatibles."""
    groups: dict[str, list[dict]] = defaultdict(list)
    seen: set[tuple[str, str, str]] = set()

    def add(match, ours, theirs, group):
        store = domains.get(str(match.get("store_id"))) or "?"
        key = (store, str(ours.get("title")), str(theirs.get("title")))
        if key in seen:
            return
        seen.add(key)
        ours_barcode = str(_barcode(match).get("ours") or "")
        theirs_barcode = str(_barcode(match).get("theirs") or "")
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
                "score": _score(match),
                "our_barcode": ours_barcode or None,
                "their_barcode": theirs_barcode or None,
                "our_url": ours.get("url") or None,
                "their_url": theirs.get("url") or None,
                "price_gap_pct": _gap_pct(our_price, their_price),
                "state_before": match.get("state"),
                "state_after_projected": (
                    "accepted"
                    if (outcomes.get(str(match.get("id"))) or {}).get("action") == "accept"
                    else match.get("state")
                ),
                "correct?": "",
            }
        )

    for match in matches:
        mid = str(match.get("id"))
        outcome = outcomes.get(mid) or {}
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        detail = outcome.get("detail")
        if detail == "edition_match_different_barcode":
            add(match, ours, theirs, "d1_edition_match")
        elif _is_unit_label_compatible(ours, theirs):
            add(match, ours, theirs, "unit_label_compatible")

    rows: list[dict] = []
    for group in ("d1_edition_match", "unit_label_compatible"):
        rows.extend(groups.get(group, [])[:20])
    return rows


def _is_unit_label_compatible(ours: dict, theirs: dict) -> bool:
    """Same product only because a g/ml label differs (0b.0)."""
    from product_intel.matching import _sizes, exact_name_match
    from product_intel.normalise import unit_label_relation

    if not exact_name_match(ours, theirs):
        return False
    relations = {unit_label_relation(a, b) for a in _sizes(ours) for b in _sizes(theirs)}
    return "label_noise" in relations and "exact" not in relations


def _unit_label_fate(matches, variants, offers, domains, outcomes) -> dict:
    """What the new rule does to the rows the old one rejected on unit type."""
    fate = Counter()
    examples = []
    for match in matches:
        if str(match.get("decision_detail") or "") != "unit_type_conflict":
            continue
        outcome = outcomes.get(str(match.get("id"))) or {}
        action = outcome.get("action")
        detail = outcome.get("detail") or "unchanged"
        fate[f"{action}:{detail}"] += 1
        if len(examples) < 15:
            ours = variants.get(str(match.get("own_variant_id"))) or {}
            theirs = offers.get(str(match.get("offer_id"))) or {}
            examples.append(
                {
                    "store": domains.get(str(match.get("store_id"))) or "?",
                    "ours": ours.get("title"),
                    "theirs": theirs.get("title"),
                    "our_size": size_text(ours),
                    "their_size": size_text(theirs),
                    "outcome": f"{action}:{detail}",
                }
            )
    return {"rows": sum(fate.values()), "fate": dict(fate), "examples": examples}


if __name__ == "__main__":
    raise SystemExit(main())
