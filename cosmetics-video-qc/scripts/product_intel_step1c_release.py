"""D13: release 7 line-word rows back to accepted (owner exception, decision 11D).

Reversible, audit-first, idempotent. Previous state saved to a rollback file.

The owner listed seven ids with titles. Two ids carry the OTHER title from the
list: d74b4b7a is the Vitamin C Serum and f8ee9d3f is the Nivea Q10 body lotion,
i.e. the last two labels are swapped. Both ids are genuine line-word rows the
owner chose, so all seven are released by id, and the swap is reported rather
than silently skipping two valid releases.

    python scripts/product_intel_step1c_release.py           # dry run
    python scripts/product_intel_step1c_release.py --apply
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

OUT = Path("E:/kilo-tmp/checkpoint12")
ROLLBACK = OUT / "d13_rollback.jsonl"

RELEASE = {
    "687e8a24-ccad-4976-b60f-858832ade9b2": "Cantu Argan Oil Leave-In Conditioning Cream",
    "a16da31b-aa18-4f33-a19e-724f477a7d52": "Cetaphil Baby Wash & Shampoo",
    "63875372-7933-45eb-bc3b-316802d66c95": "Loreal Collagen Moisture Filler",
    "967e8701-0fe7-47c9-8036-a6dee9b326f1": "Vitamin C Serum",
    "150d05cb-5fd9-48d9-9c8c-4ce45ad0d406": "Total Repair 5 Conditioner",
    "d74b4b7a-6b97-44c6-b615-0b89b5fe0c64": "Nivea Q10 Vitamin C Body Lotion",
    "f8ee9d3f-ca68-40ce-90f6-f2a806ba132f": "Vitamin C Serum",
}
OWNER_RULE = "owner_decision_11d"
NOTE = "owner decision 11D: released back to accepted"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    matches = {str(row.get("id")): row for row in repo.select_all(repo.MATCHES)}
    variants = {str(row.get("id")): row for row in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(row.get("id")): row for row in repo.select_all(repo.OFFERS)}

    plan = []
    skipped = []
    for match_id, expected in RELEASE.items():
        row = matches.get(match_id)
        if not row:
            skipped.append({"match_id": match_id, "why": "no such match"})
            continue
        if str(row.get("reviewed_by") or ""):
            skipped.append({"match_id": match_id, "why": "human decided"})
            continue
        # Idempotent: already accepted by this decision means nothing to do.
        if str(row.get("state")) == "accepted" and str(row.get("system_rule")) == OWNER_RULE:
            continue
        ours = variants.get(str(row.get("own_variant_id"))) or {}
        theirs = offers.get(str(row.get("offer_id"))) or {}
        plan.append(
            {
                "match_id": match_id,
                "expected": expected,
                "our_title": ours.get("title"),
                "their_title": theirs.get("title"),
                "previous_state": row.get("state"),
                "previous_detail": row.get("decision_detail"),
                "previous_reason": row.get("reason"),
                "previous_confidence": row.get("confidence"),
                "previous_system_rule": row.get("system_rule"),
                "previous_note": row.get("review_note"),
            }
        )

    summary = {
        "mode": "APPLY" if args.apply else "DRY-RUN",
        "rows": len(plan),
        "skipped": skipped,
    }
    if not args.apply:
        print(json.dumps(summary, indent=2, ensure_ascii=False))
        print("dry run: nothing written")
        return 0

    OUT.mkdir(parents=True, exist_ok=True)
    with ROLLBACK.open("a", encoding="utf-8") as rollback:
        audit_rows = []
        match_rows = []
        for row in plan:
            rollback.write(json.dumps(row, ensure_ascii=False) + "\n")
            audit_rows.append(
                {
                    "match_id": row["match_id"],
                    # 036 allows confirm; this IS a confirmation by the owner.
                    "decision": "confirm",
                    "previous_state": row["previous_state"],
                    "evidence_snapshot": {
                        "owner_decision": "11D",
                        "expected_title": row["expected"],
                        "our_title": row["our_title"],
                        "their_title": row["their_title"],
                        "previous_detail": row["previous_detail"],
                    },
                    "reviewer_id": None,
                    "reviewer_kind": "system",
                    "system_rule": OWNER_RULE,
                    "note": NOTE,
                }
            )
            current = matches[row["match_id"]]
            match_rows.append(
                {
                    "id": row["match_id"],
                    "own_variant_id": current.get("own_variant_id"),
                    "store_id": current.get("store_id"),
                    "offer_id": current.get("offer_id"),
                    "evidence": current.get("evidence") or {},
                    "evidence_hash": current.get("evidence_hash"),
                    "first_seen_scan_id": current.get("first_seen_scan_id"),
                    "state": "accepted",
                    "confidence": "confirmed",
                    "reason": "strong_name",
                    "decision_detail": "owner_released",
                    "system_rule": OWNER_RULE,
                    "review_note": NOTE,
                }
            )
        rollback.flush()
        if audit_rows:
            repo.record_review_decisions_bulk(audit_rows)
        if match_rows:
            repo.upsert_matches_bulk(match_rows)
        repo.bump_data_epoch("step1c:d13_release")

    after = repo.select_all(repo.MATCHES)
    states: dict[str, int] = {}
    for row in after:
        states[str(row.get("state"))] = states.get(str(row.get("state")), 0) + 1
    summary["written"] = len(match_rows)
    summary["after_states"] = states
    summary["rollback_file"] = str(ROLLBACK)
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
