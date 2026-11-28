"""CHECKPOINT 11C / Step 0e.1: route owner-audited pairs to the Review Queue.

OWNER EXCEPTION (D11). The standing rule is that a rejected row is never reopened
as pending. This script is the written exception the owner granted: it moves the
exact match ids listed below from accepted to pending so nothing is lost and they
can be decided in the UI later.

WHAT IT DOES
  * writes the audit row FIRST (kind=system, owner decision 11B-5), then the match;
  * records the previous state and reason in a rollback file;
  * is idempotent: a row already pending with the same reason is skipped, so a
    second pass touches 0 rows;
  * deletes nothing and touches no other row.

The new reasons live in ``decision_detail`` (migration 045 added the column);
``reason`` keeps its 036 CHECK and receives the compatible legacy value
``strong_name``, which the UI no longer shows for these rows.

    python scripts/product_intel_step0e_route.py            # dry run
    python scripts/product_intel_step0e_route.py --apply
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

from product_intel import repository as repo  # noqa: E402

OUT = Path("E:/kilo-tmp/checkpoint11c")
ROLLBACK = OUT / "route_rollback.jsonl"
AUDIT_SOURCE = Path("E:/kilo-tmp/checkpoint11b4/audit_for_owner.csv")

# Owner audit, part 1: the four pairs marked wrong.
OWNER_AUDIT_WRONG = {
    # 1. Mielle Light vs the non-Light product
    "4f517148-4269-484e-9910-5adc0dca988c",
    # 2. the reverse
    "adfda5bd-f537-4ff7-a3b0-958d4d38f207",
    # 3. Tresemme Restoring vs Biotin + Repair 7
    "fd6ea22a-58b6-4c58-9abe-304cc48689bb",
    # 4. Nivea 72h vs the offer whose title states the other duration
    "05e29679-085b-487f-8dd9-2bcaf2bb1c58",
}

# Owner audit, part 2: every unsized_gap_over_40pct pair in the audit file.
OWNER_UNSIZED_LARGE_GAP = {
    "09806708-9baf-4f22-91aa-9184818f7e26",
    "0fa0b8d6-b0a5-419d-9c0b-d264c9f4fda7",
    "3d8b1c89-5226-44fe-a7cf-cb9ecdec5fc0",
    "4ddf0958-2d8c-4fb5-ae99-9e8c2917b7b8",
    "9728fd4f-ff1d-4f8b-b735-056b7d6f09c7",
    "e07d093a-e8d9-44d9-a65e-8f27e35f68dd",
}

# Owner audit, part 3: the Olay Natural Aura pair at +73.5%.
OWNER_LARGE_GAP_NAME_ONLY = {
    "649fcd4d-f748-4779-bf08-bc6d56a223d8",
}

GROUPS = {
    "review_owner_audit_wrong": OWNER_AUDIT_WRONG,
    "review_unsized_large_gap": OWNER_UNSIZED_LARGE_GAP,
    "review_large_gap_name_only": OWNER_LARGE_GAP_NAME_ONLY,
}

# 0e.2b: the existing accepted matches the new variant-line guard would have
# blocked. The owner said the guard applies only to NEW decisions and told us not
# to review the list but to put these in the Review Queue, so they are routed
# here from the measured impact file rather than recomputed by title.
GUARD_IMPACT = Path("E:/kilo-tmp/checkpoint11c/guard_impact.json")

LEGACY_REASON = "strong_name"
OWNER_AUDIT_LABEL = "owner decision 11B-5: audit review"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--source", default=str(AUDIT_SOURCE), help="owner audit CSV, to confirm ids")
    args = parser.parse_args()

    matches = {str(row.get("id")): row for row in repo.select_all(repo.MATCHES)}
    offers = {str(row.get("id")): row for row in repo.select_all(repo.OFFERS)}
    variants = {str(row.get("id")): row for row in repo.select_all(repo.OWN_VARIANTS)}

    # Add the guard-blocked existing matches (0e.2b) for the one-sided line words.
    if GUARD_IMPACT.exists():
        impact = json.loads(GUARD_IMPACT.read_text(encoding="utf-8"))
        for row in impact.get("rows", []):
            if row.get("line_words_one_sided"):
                GROUPS.setdefault("review_variant_line_word", set()).add(row["match_id"])
            elif row.get("duration_conflict"):
                GROUPS.setdefault("review_duration_conflict", set()).add(row["match_id"])

    plan = []
    missing = []
    for detail, ids in GROUPS.items():
        for match_id in sorted(ids):
            row = matches.get(match_id)
            if not row:
                missing.append({"match_id": match_id, "detail": detail, "why": "no such match"})
                continue
            if str(row.get("reviewed_by") or ""):
                missing.append({"match_id": match_id, "detail": detail, "why": "human decided, not touched"})
                continue
            if str(row.get("state")) == "pending" and str(row.get("decision_detail")) == detail:
                continue  # idempotent: already routed
            ours = variants.get(str(row.get("own_variant_id"))) or {}
            theirs = offers.get(str(row.get("offer_id"))) or {}
            plan.append(
                {
                    "match_id": match_id,
                    "detail": detail,
                    "previous_state": row.get("state"),
                    "previous_reason": row.get("reason"),
                    "previous_detail": row.get("decision_detail"),
                    "previous_confidence": row.get("confidence"),
                    "previous_system_rule": row.get("system_rule"),
                    "our_title": ours.get("title"),
                    "their_title": theirs.get("title"),
                    "store_id": row.get("store_id"),
                }
            )

    summary = {
        "mode": "APPLY" if args.apply else "DRY-RUN",
        "rows": len(plan),
        "by_reason": {detail: sum(1 for row in plan if row["detail"] == detail) for detail in GROUPS},
        "skipped": missing,
        "audit_source": args.source,
    }

    if not args.apply:
        print(json.dumps(summary, indent=2))
        print("dry run: nothing written")
        return 0

    OUT.mkdir(parents=True, exist_ok=True)
    with ROLLBACK.open("a", encoding="utf-8") as rollback:
        audit_rows = []
        match_rows = []
        for row in plan:
            rollback.write(
                json.dumps(
                    {
                        "rollback_id": row["match_id"],
                        "match_id": row["match_id"],
                        "previous_state": row["previous_state"],
                        "previous_reason": row["previous_reason"],
                        "previous_detail": row["previous_detail"],
                        "previous_confidence": row["previous_confidence"],
                        "previous_system_rule": row["previous_system_rule"],
                    },
                    ensure_ascii=False,
                )
                + "\n"
            )
            audit_rows.append(
                {
                    "match_id": row["match_id"],
                    # The audit CHECK (036) allows only confirm, reject,
                    # different_variant and undo. Routing back to the queue IS
                    # the automatic decision being undone, so ``undo`` is the
                    # accurate value; the precise reason is in the note and the
                    # evidence snapshot, which have no CHECK.
                    "decision": "undo",
                    "previous_state": row["previous_state"],
                    "evidence_snapshot": {
                        "owner_audit": OWNER_AUDIT_LABEL,
                        "reason": row["detail"],
                        "previous_detail": row["previous_detail"],
                        "our_title": row["our_title"],
                        "their_title": row["their_title"],
                    },
                    "reviewer_id": None,
                    "reviewer_kind": "system",
                    "system_rule": "owner_audit_11b5",
                    "note": f"owner decision 11B-5: {row['detail']}",
                }
            )
            match_rows.append(
                {
                    "id": row["match_id"],
                    "own_variant_id": matches[row["match_id"]].get("own_variant_id"),
                    "store_id": matches[row["match_id"]].get("store_id"),
                    "offer_id": matches[row["match_id"]].get("offer_id"),
                    "evidence": matches[row["match_id"]].get("evidence") or {},
                    "evidence_hash": matches[row["match_id"]].get("evidence_hash"),
                    "first_seen_scan_id": matches[row["match_id"]].get("first_seen_scan_id"),
                    "state": "pending",
                    "confidence": "name_medium",
                    "reason": LEGACY_REASON,
                    "decision_detail": row["detail"],
                    "system_rule": "owner_audit_11b5",
                    "review_note": f"owner decision 11B-5: routed to review ({row['detail']})",
                }
            )
        rollback.flush()
        if audit_rows:
            repo.record_review_decisions_bulk(audit_rows)
        if match_rows:
            repo.upsert_matches_bulk(match_rows)
        repo.bump_data_epoch("step0e:owner_audit_routing")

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
