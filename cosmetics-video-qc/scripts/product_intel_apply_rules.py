"""CHECKPOINT 9 B.1 - automatic review rules, dry run and batched apply.

Prints, before anything is written:
  * how many rows each rule would touch, by store;
  * the name-score distribution of the rule 1 (barcode_differs) rejections in
    the buckets >= 0.86, 0.75-0.86 and < 0.75;
  * the 25 highest-scoring rule 1 rejections, with both titles and scores.

Apply updates product_intel_matches and inserts audit rows only. It never
deletes, never touches a row a person decided, and never re-decides a row whose
system decision was undone. Batches are about 5,000 rows, with a count before and
after, and the data epoch is bumped once at the end.

Usage:
    python scripts/product_intel_apply_rules.py                 # dry run
    python scripts/product_intel_apply_rules.py --apply
    python scripts/product_intel_apply_rules.py --apply --limit 5000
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
    RULE_BARCODE_DIFFERS,
    RULE_CONFIRM_NAME,
    apply_rules,
    candidate_counts,
    score_bucket,
)
from product_intel.matching import RULE_SCORE  # noqa: E402

BATCH = 5_000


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


def plan(matches: list[dict], own: dict, offers: dict, undone: set[str]) -> dict:
    counts = candidate_counts(matches)
    by_store: dict[str, Counter] = defaultdict(Counter)
    rule1_scores: list[dict] = []
    rule3_buckets = Counter()
    accepted = 0
    rejected = 0
    ambiguous = 0
    skipped_human = 0
    skipped_undone = 0

    for match in matches:
        store_id = str(match.get("store_id") or "")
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
        if outcome.action == "accept":
            accepted += 1
            by_store[store_id][RULE_CONFIRM_NAME] += 1
        elif outcome.action == "reject":
            rejected += 1
            by_store[store_id][RULE_BARCODE_DIFFERS] += 1
            score = _score(match)
            rule1_scores.append(
                {
                    "match_id": str(match.get("id") or ""),
                    "store_id": store_id,
                    "score": score,
                    "ours": (match.get("evidence") or {}).get("name", {}).get("ours"),
                    "theirs": (match.get("evidence") or {}).get("name", {}).get("theirs"),
                }
            )
        elif outcome.reason == "ambiguous_name":
            ambiguous += 1
            by_store[store_id]["ambiguous_name"] += 1

    for row in rule1_scores:
        score = row["score"]
        if score is None:
            rule3_buckets["unknown"] += 1
        elif score >= 0.86:
            rule3_buckets["gte_0.86"] += 1
        elif score >= 0.75:
            rule3_buckets["0.75_0.86"] += 1
        else:
            rule3_buckets["lt_0.75"] += 1

    top = sorted(rule1_scores, key=lambda row: (row["score"] is not None, row["score"] or 0), reverse=True)[:25]
    return {
        "rows_scanned": len(matches),
        "rule1_auto_reject": rejected,
        "rule3_auto_confirm": accepted,
        "rule3_ambiguous_left_pending": ambiguous,
        "skipped_human_decided": skipped_human,
        "skipped_undone": skipped_undone,
        "rule1_score_distribution": dict(rule3_buckets),
        "top_25_rule1_rejections": top,
        "by_store": {
            store_id: dict(counter)
            for store_id, counter in sorted(by_store.items(), key=lambda item: -sum(item[1].values()))
        },
    }


def report_domains(by_store: dict) -> dict:
    stores = {str(row.get("id")): row for row in repo.list_stores(enabled_only=False)}
    return {
        stores.get(store_id, {}).get("domain", store_id): counts
        for store_id, counts in by_store.items()
    }


def live_counts() -> dict:
    matches = _matches()
    states = Counter(str(row.get("state")) for row in matches)
    confidence = Counter(
        f"{row.get('state')}/{row.get('confidence')}" for row in matches
    )
    reasons = Counter(
        str(row.get("reason"))
        for row in matches
        if str(row.get("state")) == "pending"
    )
    return {
        "total": len(matches),
        "states": dict(states),
        "by_confidence": dict(confidence),
        "pending_by_reason": dict(reasons),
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
    counts = candidate_counts(matches)
    pending = [
        match
        for match in matches
        if str(match.get("state")) == "pending" and not match.get("reviewed_by")
    ]
    if limit:
        pending = pending[:limit]

    written = 0
    accepted = 0
    rejected = 0
    audit_rows = []
    for start in range(0, len(pending), BATCH):
        batch = pending[start : start + BATCH]
        update_rows = []
        for match in batch:
            if str(match.get("id")) in undone:
                continue
            outcome = apply_rules(
                match,
                own_variant=own.get(str(match.get("own_variant_id") or "")) or {},
                offer=offers.get(str(match.get("offer_id") or "")) or {},
                store_candidates=counts,
            )
            if outcome.action not in ("accept", "reject"):
                continue
            update = {
                "id": match["id"],
                "state": outcome.state,
                "confidence": outcome.confidence or match.get("confidence"),
                "reason": "barcode_conflict" if outcome.action == "reject" else "strong_name",
                "system_rule": outcome.rule,
                "review_note": outcome.note,
                "updated_at": None,
            }
            update_rows.append(update)
            if outcome.action == "accept":
                accepted += 1
            else:
                rejected += 1
            audit_rows.append(
                {
                    "match_id": match["id"],
                    "decision": "reject" if outcome.action == "reject" else "confirm",
                    "previous_state": "pending",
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
            audit_rows = []
        if update_rows:
            repo.update_matches_batch(update_rows)
            written += len(update_rows)
            print(f"  wrote batch: {len(update_rows)} (total {written})", flush=True)

    if written:
        repo.bump_data_epoch("auto_rules:applied")
    return {"updated": written, "accepted": accepted, "rejected": rejected}


def main() -> int:
    parser = argparse.ArgumentParser(description="Automatic review rules.")
    parser.add_argument("--apply", action="store_true", help="write the decisions")
    parser.add_argument("--limit", type=int, default=None, help="cap rows for this run")
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    args = parser.parse_args()

    matches = _matches()
    own, offers = _labels()
    undone = _undone_match_ids()
    before = live_counts()
    result = plan(matches, own, offers, undone)
    result["by_domain"] = report_domains(result.pop("by_store"))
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
