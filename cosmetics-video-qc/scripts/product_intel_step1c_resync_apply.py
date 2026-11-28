"""1c.3: resync the STALE pending rows to what today's rules decide (reversible).

WHY THIS EXISTS
    The 280 pending rows were written by earlier rule versions. Twenty-seven of
    them are a 50ml-against-453g unit conflict that the CURRENT rules reject as
    a different product, yet they sit in the Review Queue showing "Size not
    stated". Leaving them means the queue keeps asking a question the rules have
    already answered, and the KPI counts them as unresolved.

WHAT IT WILL NOT TOUCH
    * a human decision (reviewed_by set);
    * any review_* owner row (the 22 audited pairs and the line-word rows);
    * any row whose current detail already matches what the rules decide today.

    python scripts/product_intel_step1c_resync_apply.py            # dry run
    python scripts/product_intel_step1c_resync_apply.py --apply
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import experiments  # noqa: E402
from product_intel import repository as repo  # noqa: E402
from product_intel.auto_rules import apply_rules, candidate_counts  # noqa: E402
from product_intel.matching import evidence_hash, with_edition_evidence  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint12")
ROLLBACK = OUT / "resync_rollback.jsonl"

PROTECTED_DETAILS = {
    "review_owner_audit_wrong",
    "review_unsized_large_gap",
    "review_large_gap_name_only",
    "review_variant_line_word",
    "review_duration_conflict",
    "owner_released",
}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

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
    counts = candidate_counts(matches, variants)

    plan = []
    for match in matches:
        if str(match.get("state")) != "pending":
            continue
        if str(match.get("reviewed_by") or ""):
            continue
        detail = str(match.get("decision_detail") or "")
        if detail in PROTECTED_DETAILS:
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        outcome = apply_rules(match, own_variant=ours, offer=theirs, store_candidates=counts)
        if outcome.action == "none":
            continue
        new_detail = outcome.detail or outcome.reason or "?"
        if outcome.action == "pending" and new_detail == detail:
            continue
        plan.append((match, outcome, ours, theirs))

    summary = {
        "mode": "APPLY" if args.apply else "DRY-RUN",
        "rows": len(plan),
        "to_accept": sum(1 for _m, o, _a, _b in plan if o.action == "accept"),
        "to_reject": sum(1 for _m, o, _a, _b in plan if o.action == "reject"),
        "stay_pending_with_new_reason": sum(
            1 for _m, o, _a, _b in plan if o.action == "pending"
        ),
    }
    if not args.apply:
        print(json.dumps(summary, indent=2))
        print("dry run: nothing written")
        return 0

    OUT.mkdir(parents=True, exist_ok=True)
    with ROLLBACK.open("a", encoding="utf-8") as rollback:
        audit_rows = []
        match_rows = []
        for match, outcome, ours, theirs in plan:
            rollback.write(
                json.dumps(
                    {
                        "match_id": str(match.get("id")),
                        "previous_state": match.get("state"),
                        "previous_reason": match.get("reason"),
                        "previous_detail": match.get("decision_detail"),
                        "previous_confidence": match.get("confidence"),
                        "previous_system_rule": match.get("system_rule"),
                    },
                    ensure_ascii=False,
                )
                + "\n"
            )
            evidence = match.get("evidence") or {}
            evidence_hash_value = match.get("evidence_hash")
            if outcome.detail in ("edition_match_different_barcode", "descriptor_match"):
                barcode = evidence.get("barcode") or {}
                evidence = with_edition_evidence(
                    evidence,
                    own_barcode=str(barcode.get("ours") or ""),
                    their_barcode=str(barcode.get("theirs") or ""),
                    edition=str(ours.get("country_edition") or ""),
                )
                evidence_hash_value = evidence_hash(evidence)
            audit_rows.append(
                {
                    "match_id": str(match.get("id")),
                    "decision": "reject" if outcome.action == "reject" else "confirm",
                    "previous_state": str(match.get("state") or "pending"),
                    "evidence_snapshot": evidence,
                    "reviewer_id": None,
                    "reviewer_kind": "system",
                    "system_rule": outcome.rule,
                    "note": f"resync to current rules: {outcome.detail or outcome.reason}",
                }
            )
            match_rows.append(
                {
                    "id": match["id"],
                    "own_variant_id": match.get("own_variant_id"),
                    "store_id": match.get("store_id"),
                    "offer_id": match.get("offer_id"),
                    "evidence": evidence,
                    "evidence_hash": evidence_hash_value,
                    "first_seen_scan_id": match.get("first_seen_scan_id"),
                    "state": outcome.state or str(match.get("state") or "pending"),
                    "confidence": outcome.confidence or match.get("confidence"),
                    "reason": outcome.reason,
                    "decision_detail": outcome.detail,
                    "system_rule": outcome.rule,
                    "review_note": outcome.note,
                }
            )
        rollback.flush()
        if audit_rows:
            repo.record_review_decisions_bulk(audit_rows)
        if match_rows:
            repo.upsert_matches_bulk(match_rows)
        repo.bump_data_epoch("step1c:pending_resync")

    after = repo.select_all(repo.MATCHES)
    states: dict[str, int] = {}
    for row in after:
        states[str(row.get("state"))] = states.get(str(row.get("state")), 0) + 1
    summary["written"] = len(match_rows)
    summary["after_states"] = states
    summary["rollback_file"] = str(ROLLBACK)
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
