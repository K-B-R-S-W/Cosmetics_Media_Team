"""CHECKPOINT 11 A.9 - final matching model, dry run and batched apply.

Dry run prints, before anything is written:
  * how many rows each rule would touch, by store;
  * 40 rule-3 (confirmation) examples spread across stores;
  * the 40 highest-scoring below_threshold rejections.

Apply updates product_intel_matches and inserts audit rows only. It never
deletes, never touches a row a person decided, and never re-decides a row whose
system decision was undone. Batches are about 5,000 rows, with a count before and
after, and the data epoch is bumped once at the end.

Usage:
    python scripts/product_intel_apply_rules.py                      # dry run
    python scripts/product_intel_apply_rules.py --apply
    python scripts/product_intel_apply_rules.py --examples 40
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402
from product_intel.auto_rules import (  # noqa: E402
    RULE_BELOW_THRESHOLD,
    RULE_CONFIRM_NAME,
    RULE_HARD_CONFLICT,
    apply_rules,
    candidate_counts,
    score_bucket,
)
from product_intel.matching import RULE_SCORE  # noqa: E402
from product_intel.matching import evidence_hash, with_edition_evidence  # noqa: E402

BATCH = 5_000


def _evidence_for(match: dict, outcome, own_variant: dict) -> dict:
    """The evidence to store for this outcome.

    A D1 edition match stamps both barcodes and the edition label onto the
    evidence, so an accepted pair with differing barcodes always explains why.
    Every other outcome stores the evidence unchanged.
    """
    evidence = match.get("evidence") or {}
    if outcome.rule != "edition_match_different_barcode":
        return evidence
    barcode = evidence.get("barcode") or {}
    return with_edition_evidence(
        evidence,
        own_barcode=str(barcode.get("ours") or ""),
        their_barcode=str(barcode.get("theirs") or ""),
        edition=str((own_variant or {}).get("country_edition") or ""),
    )


def _evidence_hash_for(match: dict, outcome, own_variant: dict) -> str:
    evidence = _evidence_for(match, outcome, own_variant)
    if evidence is match.get("evidence"):
        return match.get("evidence_hash")
    return evidence_hash(evidence)


def _matches() -> list[dict]:
    return repo.select_all(repo.MATCHES)


def _undone_match_ids() -> set[str]:
    """Pairs whose system decision a person undid; the rules must skip them."""
    rows = repo.select_all(repo.REVIEW_DECISIONS)
    return {
        str(row.get("match_id"))
        for row in rows
        if row.get("undone_at") and str(row.get("reviewer_kind") or "") == "human"
    }


def _audited_match_ids() -> set[str]:
    """Matches that already have a system audit row for their current decision.

    The audit row is written before the match, so an interrupted run leaves a
    match that is still pending WITH its audit. Re-running must not append a
    second audit row for the same decision, so a match whose audit already names
    its current rule is skipped by the audit write only (the match is still
    reconciled, which is what makes the run resumable).
    """
    rows = repo.select_all(repo.REVIEW_DECISIONS)
    audited: dict[str, set[str]] = {}
    for row in rows:
        if str(row.get("reviewer_kind") or "") != "system":
            continue
        match_id = str(row.get("match_id") or "")
        rule = str(row.get("system_rule") or "")
        if match_id and rule:
            audited.setdefault(match_id, set()).add(rule)
    return audited


def _labels() -> tuple[dict[str, dict], dict[str, dict]]:
    own = {str(row.get("id")): row for row in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(row.get("id")): row for row in repo.select_all(repo.OFFERS)}
    return own, offers


def _score(match: dict) -> float | None:
    value = ((match.get("evidence") or {}).get("name") or {}).get("score")
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _title(match: dict, side: str) -> str:
    return str(((match.get("evidence") or {}).get("name") or {}).get(side) or "")


def _spread(items: list[dict], want: int) -> list[dict]:
    """Take up to ``want`` items round-robin by store so one store cannot fill it."""
    by_store: dict[str, list[dict]] = defaultdict(list)
    for item in items:
        by_store[str(item.get("store") or "")].append(item)
    picked: list[dict] = []
    queues = [list(rows) for _, rows in sorted(by_store.items())]
    while len(picked) < want and any(queues):
        for queue in queues:
            if queue and len(picked) < want:
                picked.append(queue.pop(0))
    return picked


def plan(matches: list[dict], own: dict, offers: dict, undone: set[str], examples: int = 40) -> dict:
    counts = candidate_counts(matches, own)
    by_store: dict[str, Counter] = defaultdict(Counter)
    confirm_examples: list[dict] = []
    below_examples: list[dict] = []
    skipped_human = 0
    skipped_undone = 0
    domains = {str(row.get("id")): row.get("domain") for row in repo.list_stores(enabled_only=False)}

    for match in matches:
        store_id = str(match.get("store_id") or "")
        if str(match.get("state")) not in ("pending", "rejected"):
            continue
        if match.get("reviewed_by"):
            skipped_human += 1
            by_store[store_id]["skipped_human"] += 1
            continue
        if str(match.get("id")) in undone:
            skipped_undone += 1
            by_store[store_id]["skipped_undone"] += 1
            continue
        outcome = apply_rules(
            {**match, "system_undone_at": None},
            own_variant=own.get(str(match.get("own_variant_id") or "")) or {},
            offer=offers.get(str(match.get("offer_id") or "")) or {},
            store_candidates=counts,
        )
        if outcome.action == "none":
            continue
        if outcome.action == "pending":
            by_store[store_id][f"pending:{outcome.detail or outcome.reason}"] += 1
            continue
        if outcome.action == "accept":
            by_store[store_id][outcome.rule or RULE_CONFIRM_NAME] += 1
            confirm_examples.append(
                {
                    "match_id": str(match.get("id") or ""),
                    "store": domains.get(store_id) or store_id,
                    "score": _score(match),
                    "ours": _title(match, "ours"),
                    "theirs": _title(match, "theirs"),
                    "rule": outcome.rule,
                }
            )
        else:
            by_store[store_id][outcome.detail or outcome.rule or RULE_HARD_CONFLICT] += 1
            if outcome.rule == RULE_BELOW_THRESHOLD:
                below_examples.append(
                    {
                        "match_id": str(match.get("id") or ""),
                        "store": domains.get(store_id) or store_id,
                        "score": _score(match),
                        "bucket": score_bucket(_score(match)),
                        "ours": _title(match, "ours"),
                        "theirs": _title(match, "theirs"),
                    }
                )

    below_examples.sort(key=lambda row: (row["score"] is not None, row["score"] or 0), reverse=True)
    totals = Counter()
    for counter in by_store.values():
        totals.update(counter)
    return {
        "rows_scanned": len(matches),
        "rows_touched": sum(
            count for key, count in totals.items() if not key.startswith("pending:")
        ),
        "by_rule": dict(totals),
        "confirmed_examples": _spread(confirm_examples, examples),
        "below_threshold_examples": below_examples[:examples],
        "skipped_human_decided": skipped_human,
        "skipped_undone": skipped_undone,
        "by_domain": {
            domains.get(store_id) or store_id: dict(counter)
            for store_id, counter in sorted(by_store.items(), key=lambda item: -sum(item[1].values()))
        },
    }


def live_counts() -> dict:
    matches = _matches()
    states = Counter(str(row.get("state")) for row in matches)
    confidence = Counter(f"{row.get('state')}/{row.get('confidence')}" for row in matches)
    reasons = Counter(str(row.get("reason")) for row in matches)
    return {
        "total": len(matches),
        "states": dict(states),
        "by_confidence": dict(confidence),
        "by_reason": dict(reasons),
    }


def backfill_missing_audit() -> int:
    """Insert the audit row for any match a rule decided but whose audit row was
    never written (a failed insert, an interrupted run)."""
    matches = repo.select_all(repo.MATCHES)
    decisions = repo.select_all(repo.REVIEW_DECISIONS)
    covered = {
        str(row.get("match_id") or "")
        for row in decisions
        if str(row.get("reviewer_kind") or "") == "system"
    }
    rows = []
    for match in matches:
        rule = str(match.get("system_rule") or "")
        if not rule or str(match.get("id")) in covered:
            continue
        rows.append(
            {
                "match_id": match["id"],
                "decision": "reject" if str(match.get("state")) == "rejected" else "confirm",
                "previous_state": "pending",
                "evidence_snapshot": match.get("evidence") or {},
                "reviewer_id": None,
                "reviewer_kind": "system",
                "system_rule": rule,
                "note": match.get("review_note"),
            }
        )
    for start in range(0, len(rows), BATCH):
        repo.record_review_decisions_bulk(rows[start : start + BATCH])
        print(f"  backfilled audit: {min(start + BATCH, len(rows))} of {len(rows)}", flush=True)
    return len(rows)


def apply_rules_to_live(*, limit: int | None = None) -> dict:
    matches = _matches()
    own, offers = _labels()
    undone = _undone_match_ids()
    already_audited = _audited_match_ids()
    counts = candidate_counts(matches, own)
    decidable = [
        match
        for match in matches
        if str(match.get("state")) in ("pending", "rejected") and not match.get("reviewed_by")
    ]
    if limit:
        decidable = decidable[:limit]

    written = 0
    accepted = 0
    rejected = 0
    for start in range(0, len(decidable), BATCH):
        batch = decidable[start : start + BATCH]
        update_rows = []
        audit_rows = []
        for match in batch:
            match_id = str(match.get("id"))
            if match_id in undone:
                continue
            own_variant = own.get(str(match.get("own_variant_id") or "")) or {}
            outcome = apply_rules(
                match,
                own_variant=own_variant,
                offer=offers.get(str(match.get("offer_id") or "")) or {},
                store_candidates=counts,
            )
            if outcome.action not in ("accept", "reject"):
                # A row the rules cannot settle keeps its state; only the
                # precise cause is refreshed so the queue labels it correctly.
                if outcome.detail and str(match.get("decision_detail") or "") != outcome.detail:
                    update_rows.append(
                        {
                            "id": match["id"],
                            "own_variant_id": match.get("own_variant_id"),
                            "store_id": match.get("store_id"),
                            "offer_id": match.get("offer_id"),
                            "evidence": match.get("evidence") or {},
                            "evidence_hash": match.get("evidence_hash"),
                            "first_seen_scan_id": match.get("first_seen_scan_id"),
                            "state": match.get("state"),
                            "confidence": match.get("confidence"),
                            "reason": match.get("reason"),
                            "decision_detail": outcome.detail,
                        }
                    )
                continue
            update_rows.append(
                {
                    "id": match["id"],
                    "own_variant_id": match.get("own_variant_id"),
                    "store_id": match.get("store_id"),
                    "offer_id": match.get("offer_id"),
                    "evidence": _evidence_for(match, outcome, own_variant),
                    "evidence_hash": _evidence_hash_for(match, outcome, own_variant),
                    "first_seen_scan_id": match.get("first_seen_scan_id"),
                    "state": outcome.state,
                    "confidence": outcome.confidence or match.get("confidence"),
                    "reason": outcome.reason,
                    "decision_detail": outcome.detail,
                    "system_rule": outcome.rule,
                    "review_note": outcome.note,
                }
            )
            if outcome.action == "accept":
                accepted += 1
            else:
                rejected += 1
            if str(outcome.rule or "") in already_audited.get(match_id, set()):
                continue
            audit_rows.append(
                {
                    "match_id": match["id"],
                    "decision": "reject" if outcome.action == "reject" else "confirm",
                    "previous_state": str(match.get("state") or "pending"),
                    "evidence_snapshot": match.get("evidence") or {},
                    "reviewer_id": None,
                    "reviewer_kind": "system",
                    "system_rule": outcome.rule,
                    "note": outcome.note,
                }
            )
        # Audit first, then the match, for the same reason as the worker: a crash
        # between the two leaves an audit row for a still-pending match that the
        # next run re-decides, never a decided match with no audit.
        if audit_rows:
            repo.record_review_decisions_bulk(audit_rows)
        if update_rows:
            repo.upsert_matches_bulk(update_rows)
            written += len(update_rows)
            print(f"  wrote batch: {len(update_rows)} (total {written})", flush=True)

    if written:
        repo.bump_data_epoch("auto_rules:final_model")
    return {"updated": written, "accepted": accepted, "rejected": rejected}


def sync_decision_detail() -> int:
    """Fill the precise cause on rows a rule decided before migration 045.

    Metadata only: state, confidence and reason are copied unchanged, so this
    cannot alter a decision. Rows a person decided have no system rule and are
    not touched.
    """
    matches = _matches()
    rows = []
    for match in matches:
        rule = str(match.get("system_rule") or "")
        if not rule or match.get("decision_detail"):
            continue
        detail = {
            "barcode_match": "barcode_match",
            "barcode_differs": "barcode_conflict",
            "name_confirmed": "confirmed_by_rule",
        }.get(rule)
        if not detail:
            continue
        rows.append(
            {
                "id": match["id"],
                "own_variant_id": match.get("own_variant_id"),
                "store_id": match.get("store_id"),
                "offer_id": match.get("offer_id"),
                "evidence": match.get("evidence") or {},
                "evidence_hash": match.get("evidence_hash"),
                "first_seen_scan_id": match.get("first_seen_scan_id"),
                "state": match.get("state"),
                "confidence": match.get("confidence"),
                "reason": match.get("reason"),
                "decision_detail": detail,
            }
        )
    for start in range(0, len(rows), BATCH):
        repo.upsert_matches_bulk(rows[start : start + BATCH])
    if rows:
        repo.bump_data_epoch("auto_rules:detail_backfill")
    return len(rows)


def main() -> int:
    parser = argparse.ArgumentParser(description="Final automatic review rules.")
    parser.add_argument("--apply", action="store_true", help="write the decisions")
    parser.add_argument("--limit", type=int, default=None, help="cap rows for this run")
    parser.add_argument("--examples", type=int, default=40, help="examples per rule")
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    args = parser.parse_args()

    matches = _matches()
    own, offers = _labels()
    undone = _undone_match_ids()
    before = live_counts()
    result = plan(matches, own, offers, undone, examples=args.examples)
    payload = {
        "mode": "APPLY" if args.apply else "DRY-RUN",
        "rule_score": RULE_SCORE,
        "before": before,
        "plan": result,
    }
    print(json.dumps(payload, indent=2, default=str))

    if not args.apply:
        print("dry run: nothing written")
        return 0

    applied = apply_rules_to_live(limit=args.limit)
    applied["audit_backfilled"] = backfill_missing_audit()
    applied["detail_backfilled"] = sync_decision_detail()
    payload["applied"] = applied
    payload["after"] = live_counts()
    payload["epoch"] = repo.get_data_epoch()
    if args.json:
        print(json.dumps(payload, indent=2, default=str))
    else:
        print(json.dumps({"applied": applied, "after": payload["after"], "epoch": payload["epoch"]}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
