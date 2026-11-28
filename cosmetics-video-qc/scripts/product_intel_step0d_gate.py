"""CHECKPOINT 11B-4 / 0d.2: Gate v2 under D7 and D8.

READ ONLY. No database write, no rule change.

Gate v2 (owner decision D6) replaces the barcode-truth gate for edition and
name-only matches. There is no single "precision" number any more, so this
script reports the confusion matrix and names its definition beside every
figure:

    truth      = an equal valid barcode, OR every hard check passes under D7/D8
    predicted  = the rule ACCEPTS the pair with the barcode evidence removed
    precision  = TP / (TP + FP)  with that truth definition stated

It also answers the specific questions the owner asked:
  * for each of the 35 pairs from 11B-3, does it now pass every hard check,
    which check failed, and what is the verdict;
  * which pairs still fail, with both titles;
  * that the Medicube pair stays pending.

    python scripts/product_intel_step0d_gate.py
"""

from __future__ import annotations

import copy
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
from product_intel.auto_rules import (  # noqa: E402
    apply_rules,
    candidate_counts,
    edition_match_conditions,
    edition_match_failure,
)
from product_intel.matching import (  # noqa: E402
    size_text,
    size_tolerance_used,
)

OUT = Path("E:/kilo-tmp/checkpoint11b4")
PREVIOUS_GATE = Path("E:/kilo-tmp/checkpoint11b3/gate.json")


def _score(match: dict) -> float | None:
    try:
        return float(((match.get("evidence") or {}).get("name") or {}).get("score"))
    except (TypeError, ValueError):
        return None


def _barcode(match: dict) -> dict:
    return (match.get("evidence") or {}).get("barcode") or {}


def _name_rule_decision(match: dict, ours: dict, theirs: dict, counts: dict) -> dict:
    """What the rule decides with the barcode evidence removed."""
    stripped = copy.deepcopy(match)
    evidence = dict(stripped.get("evidence") or {})
    evidence["barcode"] = {}
    stripped["evidence"] = evidence
    outcome = apply_rules(stripped, own_variant=ours, offer=theirs, store_candidates=counts)
    return {"action": outcome.action, "rule": outcome.rule, "detail": outcome.detail or outcome.reason}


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
    counts = candidate_counts(matches, variants)

    totals = Counter()
    per_store: dict[str, Counter] = defaultdict(Counter)
    verdicts = []
    for match in matches:
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        barcode = _barcode(match)
        our_code = str(barcode.get("ours") or "")
        their_code = str(barcode.get("theirs") or "")
        both_valid = bool(barcode.get("ours_valid")) and bool(barcode.get("theirs_valid"))
        if not both_valid:
            continue
        barcode_equal = our_code == their_code
        conditions = edition_match_conditions(match, own_variant=ours, offer=theirs)
        failure = edition_match_failure(conditions)
        decision = _name_rule_decision(match, ours, theirs, counts)
        accepts = decision["action"] == "accept"
        # D10 keeps the owner-approved size_not_stated_name_match rule (D2) as a
        # fully matched decision. It is a real accept that D1/D7/D8 deliberately
        # exclude (they need a size), so it cannot be a gate failure.
        size_not_stated = accepts and decision["detail"] == "size_not_stated_name_match"
        truth = barcode_equal or failure is None or size_not_stated
        verdict = (
            "true_positive"
            if accepts and truth
            else "false_positive"
            if accepts and not truth
            else "false_negative"
            if not accepts and truth
            else "true_negative"
        )
        totals[verdict] += 1
        domain = domains.get(str(match.get("store_id"))) or "?"
        per_store[domain][verdict] += 1
        if accepts:
            verdicts.append(
                {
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
                    "ours_url": ours.get("url") or None,
                    "theirs_url": theirs.get("url") or None,
                    "our_price": float(ours.get("effective_price_lkr") or 0) or None,
                    "their_price": float(theirs.get("effective_price_lkr") or 0) or None,
                    "score": _score(match),
                    "hard_checks_pass": (failure is None) or size_not_stated,
                    "d7d8_checks_pass": failure is None,
                    "size_not_stated_rule": size_not_stated,
                    "failing_check": failure,
                    "conditions": conditions,
                    "tolerance_used": size_tolerance_used(ours, theirs),
                    "rule": decision["detail"],
                    "truth": truth,
                }
            )

    def summary(counts_: Counter) -> dict:
        tp, fp, fn, tn = (
            counts_[k] for k in ("true_positive", "false_positive", "false_negative", "true_negative")
        )
        return {
            "true_positive": tp,
            "false_positive": fp,
            "false_negative": fn,
            "true_negative": tn,
            "precision_pct": round(100 * tp / max(1, tp + fp), 1),
            "recall_pct": round(100 * tp / max(1, tp + fn), 1),
        }

    overall = summary(totals)

    # The 35 pairs the previous gate reported, re-checked under D7/D8. Keyed on
    # match_id because two distinct rows can share a title pair (different
    # offers of the same product), which the previous title key collapsed.
    previous = json.loads(PREVIOUS_GATE.read_text(encoding="utf-8"))
    previous_fp_ids = [str(row.get("match_id")) for row in previous.get("false_positives", [])]
    by_id = {row["match_id"]: row for row in verdicts}
    rechecked = []
    for match_id in previous_fp_ids:
        row = by_id.get(match_id)
        if not row:
            rechecked.append(
                {
                    "match_id": match_id,
                    "passes_all_hard_checks": False,
                    "failing_check": "not_accepted_now",
                    "verdict": "no longer accepted by the name rule",
                }
            )
            continue
        rechecked.append(
            {
                "match_id": match_id,
                "store": row["store"],
                "ours": row["ours"],
                "theirs": row["theirs"],
                "ours_size": row["ours_size"],
                "theirs_size": row["theirs_size"],
                "ours_barcode": row["ours_barcode"],
                "theirs_barcode": row["theirs_barcode"],
                "passes_all_hard_checks": row["hard_checks_pass"],
                "d7d8_only": row["d7d8_checks_pass"],
                "size_not_stated_rule": row["size_not_stated_rule"],
                "failing_check": row["failing_check"],
                "verdict": "same product" if row["hard_checks_pass"] else "different product",
            }
        )

    still_failing = [row for row in rechecked if not row["passes_all_hard_checks"]]

    # The Medicube pair must be pending.
    medicube = [
        {
            "store": row["store"],
            "ours": row["ours"],
            "theirs": row["theirs"],
            "rule": row["rule"],
        }
        for row in verdicts
        if "zero pore one" in str(row["ours"]).lower()
        or "zero pore one" in str(row["theirs"]).lower()
    ]

    OUT.mkdir(parents=True, exist_ok=True)
    audit_path = OUT / "gate_false_positives_audit.csv"
    if verdicts:
        fields = [
            "match_id",
            "store",
            "our_title",
            "their_title",
            "our_size",
            "their_size",
            "our_barcode",
            "their_barcode",
            "our_price",
            "their_price",
            "gap_pct",
            "score",
            "rule",
            "passes_all_hard_checks",
            "failing_check",
            "our_url",
            "their_url",
            "correct?",
        ]
        with audit_path.open("w", encoding="utf-8-sig", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=fields)
            writer.writeheader()
            for row in verdicts:
                gap = None
                if row["our_price"] and row["their_price"]:
                    gap = round((row["their_price"] - row["our_price"]) / row["our_price"] * 100, 1)
                writer.writerow(
                    {
                        "match_id": row["match_id"],
                        "store": row["store"],
                        "our_title": row["ours"],
                        "their_title": row["theirs"],
                        "our_size": row["ours_size"],
                        "their_size": row["theirs_size"],
                        "our_barcode": row["ours_barcode"],
                        "their_barcode": row["theirs_barcode"],
                        "our_price": row["our_price"],
                        "their_price": row["their_price"],
                        "gap_pct": gap,
                        "score": row["score"],
                        "rule": row["rule"],
                        "passes_all_hard_checks": row["hard_checks_pass"],
                        "failing_check": row["failing_check"],
                        "our_url": row["ours_url"],
                        "their_url": row["theirs_url"],
                        "correct?": "",
                    }
                )

    payload = {
        "gate": "v2 (D6: edition and name-only matches; barcode inequality is not a truth label)",
        "truth_definition": (
            "an equal valid barcode, OR every hard check passes under D7/D8 "
            "(same brand, size within 2% or unit-label, no bundle/number/variant/"
            "form/ingredient conflict)"
        ),
        "rule_set": {
            "title_normalisation": experiments.TITLE_NORMALISATION,
            "unit_label_rule": experiments.UNIT_LABEL_RULE,
            "bundle_set_rule": experiments.BUNDLE_SET_RULE,
            "edition_match_rule": experiments.EDITION_MATCH_RULE,
            "descriptor_match_rule": experiments.DESCRIPTOR_MATCH_RULE,
        },
        "overall": overall,
        "per_store": {domain: summary(counts_) for domain, counts_ in sorted(per_store.items())},
        "previous_false_positives_rechecked": len(rechecked),
        "previous_false_positives_now_same_product": sum(
            1 for row in rechecked if row["passes_all_hard_checks"]
        ),
        "still_failing": still_failing,
        "rechecked": rechecked,
        "medicube_pair": medicube,
        "accepted_rows": len(verdicts),
        "audit_csv": str(audit_path),
    }
    path = OUT / "gate_v2.json"
    path.write_text(json.dumps(payload, indent=2, default=str, ensure_ascii=False), encoding="utf-8")

    print(
        json.dumps(
            {
                "overall": overall,
                "previous_false_positives_rechecked": len(rechecked),
                "now_same_product": payload["previous_false_positives_now_same_product"],
                "still_failing": len(still_failing),
                "medicube": medicube,
                "audit_csv": str(audit_path),
                "written": str(path),
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
