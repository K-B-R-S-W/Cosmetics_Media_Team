"""CHECKPOINT 11B-3 / Step 0c.1: recompute the 0.12 gate under the D1 definition.

READ ONLY. No database write, no rule change.

The owner's D1 definition: a pair whose two valid barcodes DIFFER is still the
same product when ALL of these hold —

    identical normalised names (v2 normaliser)
    same brand
    equal size after the unit-label rule (no size tolerance)
    no bundle / product-type conflict
    no number conflict (SPF, percentages, shade, variant)
    no form conflict

Everything else with differing barcodes keeps the veto.

The gate is about name-only PRECISION, so the predicted positive is what the
name rule would actually ACCEPT once the barcode evidence is removed. A pair the
name rule leaves pending is not "the name rule says same" and is not counted as
a false positive. Two readings are reported:

  A. strict D1 truth, predicted = the name rule accepts
  B. the same, but a name-rule accept caused by the owner-approved
     size_not_stated_name_match rule also counts as truth (that rule is applied
     as fully matched by D2, so it cannot simultaneously be a gate failure).
     This variant is disclosed, not used to pass the gate.

    truth = barcode_equal OR d1_same [OR size_not_stated accept in variant B]
    TP = accept AND truth    FP = accept AND NOT truth
    FN = NOT accept AND truth

    python scripts/product_intel_step0c_gate.py
"""

from __future__ import annotations

import copy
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
from product_intel.auto_rules import apply_rules, candidate_counts  # noqa: E402
from product_intel.matching import (  # noqa: E402
    bundle_conflict_for,
    exact_name_match,
    form_conflict_for,
    numbers_conflict,
    size_equal_strict,
    size_text,
    variant_conflict_for,
)
from product_intel.normalise import brand_key, tokenise  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint11b3")
GATE = 90.0


def _score(match: dict) -> float | None:
    try:
        return float(((match.get("evidence") or {}).get("name") or {}).get("score"))
    except (TypeError, ValueError):
        return None


def _barcode(match: dict) -> tuple[str, str, bool, bool]:
    b = (match.get("evidence") or {}).get("barcode") or {}
    return (
        str(b.get("ours") or ""),
        str(b.get("theirs") or ""),
        bool(b.get("ours_valid")),
        bool(b.get("theirs_valid")),
    )


def d1_conditions(ours: dict, theirs: dict, match: dict) -> dict[str, bool]:
    """Every D1 condition, one flag each, so a failure names itself."""
    our_brand = brand_key(ours.get("brand_key") or ours.get("brand_raw") or "")
    their_brand = brand_key(theirs.get("brand_key") or theirs.get("brand_raw") or "")
    number_state = str((match.get("evidence") or {}).get("numbers") or "")
    return {
        "name_identical_v2": exact_name_match(ours, theirs),
        "same_brand": bool(our_brand) and our_brand == their_brand,
        "size_equal_after_unit_rule": size_equal_strict(ours, theirs),
        "no_bundle_conflict": not bundle_conflict_for(ours, theirs),
        "no_number_conflict": not numbers_conflict(number_state),
        "no_variant_conflict": not variant_conflict_for(ours, theirs),
        "no_form_conflict": not form_conflict_for(ours, theirs),
    }


def d1_same(conditions: dict[str, bool]) -> bool:
    return all(conditions.values())


def _first_failure(conditions: dict[str, bool]) -> str:
    for name, passed in conditions.items():
        if not passed:
            return name
    return "none"


def _name_rule_decision(match: dict, ours: dict, theirs: dict, counts: dict) -> dict:
    """What the name rule decides when the barcode evidence is absent."""
    stripped = copy.deepcopy(match)
    evidence = dict(stripped.get("evidence") or {})
    evidence["barcode"] = {}
    stripped["evidence"] = evidence
    outcome = apply_rules(
        stripped,
        own_variant=ours,
        offer=theirs,
        store_candidates=counts,
    )
    return {
        "action": outcome.action,
        "rule": outcome.rule,
        "detail": outcome.detail or outcome.reason,
    }


def main() -> int:
    experiments.set_flags(
        unit_label_rule="label_noise",
        title_normalisation="v2",
        bundle_set_rule=True,
    )

    stores = {str(r.get("id")): r for r in repo.list_stores(enabled_only=False)}
    domains = {sid: r.get("domain") for sid, r in stores.items()}
    variants = {str(r.get("id")): r for r in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(r.get("id")): r for r in repo.select_all(repo.OFFERS)}
    matches = repo.select_all(repo.MATCHES)
    counts = candidate_counts(matches, variants)

    totals = Counter()
    per_store: dict[str, Counter] = defaultdict(Counter)
    false_positives: list[dict] = []
    false_negatives: list[dict] = []
    d1_pairs: list[dict] = []
    size_not_stated_accepts = 0

    for match in matches:
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        our_code, their_code, our_valid, their_valid = _barcode(match)
        if not (our_valid and their_valid):
            continue
        barcode_equal = our_code == their_code
        conditions = d1_conditions(ours, theirs, match)
        d1 = d1_same(conditions)
        decision = _name_rule_decision(match, ours, theirs, counts)
        accepts = decision["action"] == "accept"
        if accepts and decision["detail"] == "size_not_stated_name_match":
            size_not_stated_accepts += 1
        truth = barcode_equal or d1

        outcome = (
            "true_positive"
            if accepts and truth
            else "false_positive"
            if accepts and not truth
            else "false_negative"
            if not accepts and truth
            else "true_negative"
        )
        totals[outcome] += 1
        domain = domains.get(str(match.get("store_id"))) or "?"
        per_store[domain][outcome] += 1

        row = {
            "match_id": str(match.get("id")),
            "own_variant_id": str(ours.get("id")),
            "offer_id": str(theirs.get("id")),
            "store": domain,
            "ours": ours.get("title"),
            "theirs": theirs.get("title"),
            "ours_size": size_text(ours),
            "theirs_size": size_text(theirs),
            "ours_barcode": our_code or None,
            "theirs_barcode": their_code or None,
            "barcode_equal": barcode_equal,
            "score": _score(match),
            "state": match.get("state"),
            "detail_before": match.get("decision_detail") or match.get("reason"),
            "name_rule": decision,
            "conditions": conditions,
            "first_failure": "none" if truth else _first_failure(conditions),
        }
        if outcome == "false_positive":
            false_positives.append(row)
        elif outcome == "false_negative":
            false_negatives.append(row)
        elif outcome == "true_positive" and not barcode_equal:
            d1_pairs.append(row)

    def summary(counts_: Counter) -> dict:
        tp, fp, fn, tn = (
            counts_[k] for k in ("true_positive", "false_positive", "false_negative", "true_negative")
        )
        return {
            "true_positive": tp,
            "false_positive": fp,
            "false_negative": fn,
            "true_negative": tn,
            "pairs": tp + fp + fn + tn,
            "precision_pct": round(100 * tp / max(1, tp + fp), 1),
            "recall_pct": round(100 * tp / max(1, tp + fn), 1),
        }

    overall = summary(totals)
    gate_pass = overall["precision_pct"] >= GATE

    # Variant B, disclosed only: the owner-approved size_not_stated accepts are
    # the same product by D2, so counting them as false positives would make the
    # gate contradict the rule set it is gating.
    variant_b = Counter(totals)
    for row in false_positives:
        if row["name_rule"]["detail"] == "size_not_stated_name_match":
            variant_b["false_positive"] -= 1
            variant_b["true_positive"] += 1
    overall_b = summary(variant_b)

    # The 175 -> 220 reconciliation: both barcodes valid and different, score
    # >= 0.86, not a D1 pair, with the failing condition and the token差.
    gap_rows = []
    for match in matches:
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        our_code, their_code, our_valid, their_valid = _barcode(match)
        if not (our_valid and their_valid) or our_code == their_code:
            continue
        score = _score(match)
        if score is None or score < 0.86:
            continue
        conditions = d1_conditions(ours, theirs, match)
        if d1_same(conditions):
            continue
        our_tokens = set(tokenise(str(ours.get("title") or "")))
        their_tokens = set(tokenise(str(theirs.get("title") or "")))
        gap_rows.append(
            {
                "store": domains.get(str(match.get("store_id"))) or "?",
                "ours": ours.get("title"),
                "theirs": theirs.get("title"),
                "ours_size": size_text(ours),
                "theirs_size": size_text(theirs),
                "ours_barcode": our_code,
                "theirs_barcode": their_code,
                "score": score,
                "first_failure": _first_failure(conditions),
                "tokens_only_ours": sorted(our_tokens - their_tokens),
                "tokens_only_theirs": sorted(their_tokens - our_tokens),
            }
        )

    gap_causes = Counter()
    for row in gap_rows:
        if row["first_failure"] == "name_identical_v2":
            if row["tokens_only_ours"] or row["tokens_only_theirs"]:
                gap_causes["token_difference"] += 1
            else:
                gap_causes["normalisation_only_difference"] += 1
        elif row["first_failure"] == "size_equal_after_unit_rule":
            gap_causes["size_not_exactly_equal"] += 1
        else:
            gap_causes[row["first_failure"]] += 1

    payload = {
        "definition": "D1 (edition pairs with differing barcodes count as the same product)",
        "predicted_positive": "the name rule ACCEPTS with the barcode evidence removed",
        "rule_set": {
            "title_normalisation": experiments.TITLE_NORMALISATION,
            "unit_label_rule": experiments.UNIT_LABEL_RULE,
            "bundle_set_rule": experiments.BUNDLE_SET_RULE,
        },
        "gate_threshold_pct": GATE,
        "gate_pass": gate_pass,
        "overall": overall,
        "variant_b_disclosed": overall_b,
        "size_not_stated_accepts": size_not_stated_accepts,
        "per_store": {domain: summary(counts_) for domain, counts_ in sorted(per_store.items())},
        "false_positive_count": len(false_positives),
        "false_positives": false_positives,
        "false_negative_count": len(false_negatives),
        "false_negatives_examples": false_negatives[:40],
        "d1_edition_pairs": len(d1_pairs),
        "d1_edition_examples": d1_pairs[:20],
        "gap_175_to_220": {
            "rows": len(gap_rows),
            "causes": dict(gap_causes),
            "examples": gap_rows[:40],
        },
    }
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / "gate.json"
    path.write_text(json.dumps(payload, indent=2, default=str), encoding="utf-8")
    print(
        json.dumps(
            {
                "gate_pass": gate_pass,
                "overall": overall,
                "variant_b_disclosed": overall_b,
                "size_not_stated_accepts": size_not_stated_accepts,
                "false_positives": len(false_positives),
                "d1_edition_pairs": len(d1_pairs),
                "gap_rows": len(gap_rows),
                "gap_causes": dict(gap_causes),
                "written": str(path),
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
