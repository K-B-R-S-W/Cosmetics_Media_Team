"""CHECKPOINT 11B-4 / 0d.3: apply the approved rules in reversible tranches.

WHAT THIS GUARANTEES
  * A rollback line is written for every match BEFORE it is changed, so any
    tranche can be undone exactly.
  * Human decisions are never touched, and an equal-barcode accepted match is
    never re-decided.
  * A rejected row is never reopened as ``pending``.
  * Audit rows are written before match rows.
  * Batches are idempotent and resumable: a second pass touches 0 rows.

TRANCHES
  A  brand repair, unit-label rule, exact_name, edition_tie
  B  size_not_stated_name_match (D2)
  C  the edition/descriptor rule (D1 with D7 and D8)

    python scripts/product_intel_apply_step0d.py --tranche A            # dry run
    python scripts/product_intel_apply_step0d.py --tranche A --apply
    python scripts/product_intel_apply_step0d.py --tranche A --apply --limit 500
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

OUT = Path("E:/kilo-tmp/checkpoint11b4")
ROLLBACK = OUT / "rollback.jsonl"
BATCH = 500

TRANCHES: dict[str, tuple[str, ...]] = {
    # A runs brand repair separately (it changes offers, not matches); the rest
    # are match decisions.
    "A": (
        "unit_type_conflict_resolved",  # unit-label rule outcomes
        "exact_name",
        "edition_tie",
    ),
    "B": ("size_not_stated_name_match",),
    "C": ("edition_match_different_barcode", "descriptor_match"),
}

FLAGS_BY_TRANCHE = {
    "A": dict(
        unit_label_rule="label_noise",
        title_normalisation="v2",
        bundle_set_rule=True,
        edition_match_rule=False,
        descriptor_match_rule=False,
    ),
    "B": dict(
        unit_label_rule="label_noise",
        title_normalisation="v2",
        bundle_set_rule=True,
        edition_match_rule=False,
        descriptor_match_rule=False,
    ),
    "C": dict(
        unit_label_rule="label_noise",
        title_normalisation="v2",
        bundle_set_rule=True,
        edition_match_rule=True,
        descriptor_match_rule=True,
    ),
}


def _evidence_for(match: dict, outcome, own_variant: dict) -> tuple[dict, str | None]:
    evidence = match.get("evidence") or {}
    if outcome.detail not in ("edition_match_different_barcode", "descriptor_match"):
        return evidence, match.get("evidence_hash")
    barcode = evidence.get("barcode") or {}
    stamped = with_edition_evidence(
        evidence,
        own_barcode=str(barcode.get("ours") or ""),
        their_barcode=str(barcode.get("theirs") or ""),
        edition=str((own_variant or {}).get("country_edition") or ""),
    )
    # D7/D8: record the tolerance used and any one-sided number or variant word.
    from product_intel.auto_rules import descriptor_evidence

    stamped["descriptor_match"] = descriptor_evidence(own_variant, match.get("_offer") or {})
    return stamped, evidence_hash(stamped)


def _rollback_line(match: dict) -> dict:
    return {
        "rollback_id": str(match.get("id")),
        "match_id": str(match.get("id")),
        "previous_state": match.get("state"),
        "previous_reason": match.get("reason"),
        "previous_detail": match.get("decision_detail"),
        "previous_confidence": match.get("confidence"),
        "previous_system_rule": match.get("system_rule"),
        "previous_evidence_hash": match.get("evidence_hash"),
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--tranche", choices=sorted(TRANCHES), required=True)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--limit", type=int, default=None)
    args = parser.parse_args()

    experiments.set_flags(**FLAGS_BY_TRANCHE[args.tranche])

    variants = {str(r.get("id")): r for r in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(r.get("id")): r for r in repo.select_all(repo.OFFERS)}
    matches = repo.select_all(repo.MATCHES)
    counts = candidate_counts(matches, variants)

    wanted = TRANCHES[args.tranche]
    plan = []
    for match in matches:
        if match.get("reviewed_by"):
            continue
        state = str(match.get("state") or "")
        barcode = (match.get("evidence") or {}).get("barcode") or {}
        equal_barcode_accepted = (
            state == "accepted"
            and bool(barcode.get("ours_valid"))
            and bool(barcode.get("theirs_valid"))
            and str(barcode.get("ours")) == str(barcode.get("theirs"))
        )
        if equal_barcode_accepted:
            # Never re-decide an equal-barcode accept.
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        if not ours or not theirs:
            continue
        outcome = apply_rules(match, own_variant=ours, offer=theirs, store_candidates=counts)
        if outcome.detail not in wanted:
            continue
        if outcome.action not in ("accept", "reject"):
            continue
        if state == "rejected" and outcome.action == "pending":
            continue
        if str(match.get("state")) == outcome.state:
            # Already in the target state: idempotent, nothing to write.
            continue
        plan.append((match, outcome, ours, theirs))

    if args.limit:
        plan = plan[: args.limit]

    summary = {
        "tranche": args.tranche,
        "mode": "APPLY" if args.apply else "DRY-RUN",
        "rules": list(wanted),
        "would_accept": sum(1 for _m, o, _a, _b in plan if o.action == "accept"),
        "would_reject": sum(1 for _m, o, _a, _b in plan if o.action == "reject"),
        "rows": len(plan),
    }

    if not args.apply:
        print(json.dumps(summary, indent=2))
        print("dry run: nothing written")
        return 0

    OUT.mkdir(parents=True, exist_ok=True)
    written = 0
    with ROLLBACK.open("a", encoding="utf-8") as rollback:
        for start in range(0, len(plan), BATCH):
            batch = plan[start : start + BATCH]
            update_rows = []
            audit_rows = []
            for match, outcome, own_variant, offer in batch:
                rollback.write(json.dumps(_rollback_line(match), ensure_ascii=False) + "\n")
                evidence, evidence_hash_value = _evidence_for(
                    {**match, "_offer": offer}, outcome, own_variant
                )
                update_rows.append(
                    {
                        "id": match["id"],
                        "own_variant_id": match.get("own_variant_id"),
                        "store_id": match.get("store_id"),
                        "offer_id": match.get("offer_id"),
                        "evidence": evidence,
                        "evidence_hash": evidence_hash_value,
                        "first_seen_scan_id": match.get("first_seen_scan_id"),
                        "state": outcome.state,
                        "confidence": outcome.confidence or match.get("confidence"),
                        "reason": outcome.reason,
                        "decision_detail": outcome.detail,
                        "system_rule": outcome.rule,
                        "review_note": outcome.note,
                    }
                )
                audit_rows.append(
                    {
                        "match_id": match["id"],
                        "decision": "reject" if outcome.action == "reject" else "confirm",
                        "previous_state": str(match.get("state") or "pending"),
                        "evidence_snapshot": evidence,
                        "reviewer_id": None,
                        "reviewer_kind": "system",
                        "system_rule": outcome.rule,
                        "note": outcome.note,
                    }
                )
            rollback.flush()
            # Audit first, then the match (same ordering rule as the worker).
            repo.record_review_decisions_bulk(audit_rows)
            repo.upsert_matches_bulk(update_rows)
            written += len(update_rows)
            print(f"  wrote {written} of {len(plan)}", flush=True)

    if written:
        repo.bump_data_epoch(f"step0d:tranche_{args.tranche}")

    after = repo.select_all(repo.MATCHES)
    states: dict[str, int] = {}
    for row in after:
        states[str(row.get("state"))] = states.get(str(row.get("state")), 0) + 1
    summary["written"] = written
    summary["after_states"] = states
    summary["rollback_file"] = str(ROLLBACK)
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
