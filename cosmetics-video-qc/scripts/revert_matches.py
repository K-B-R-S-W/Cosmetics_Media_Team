"""0d.3: restore matches from the Step 0d rollback file.

DRY RUN BY DEFAULT. It prints what it would restore and writes nothing until
``--apply`` is passed.

Only the columns the apply changed are restored (state, reason, decision_detail,
confidence, system_rule). Rows are matched by ``match_id``; an entry whose match
no longer exists is reported, never created. Nothing is deleted.

    python scripts/revert_matches.py                       # dry run, all entries
    python scripts/revert_matches.py --apply
    python scripts/revert_matches.py --match-id <uuid> --apply
    python scripts/revert_matches.py --tranche-from <line-no>
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402

ROLLBACK = Path("E:/kilo-tmp/checkpoint11b4/rollback.jsonl")
BATCH = 500


def _load_entries() -> list[dict]:
    if not ROLLBACK.exists():
        return []
    entries = []
    with ROLLBACK.open(encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                entries.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    return entries


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true", help="write the restore")
    parser.add_argument("--match-id", action="append", default=None)
    parser.add_argument("--from-line", type=int, default=None)
    args = parser.parse_args()

    entries = _load_entries()
    if args.from_line:
        entries = entries[args.from_line - 1 :]
    if args.match_id:
        wanted = set(args.match_id)
        entries = [entry for entry in entries if str(entry.get("match_id")) in wanted]

    if not entries:
        print(json.dumps({"entries": 0, "note": "no rollback entries matched"}))
        return 0

    # The FIRST entry for a match is the state before the first change, which is
    # what a full revert must restore (a later line records an intermediate).
    first_by_match: dict[str, dict] = {}
    for entry in entries:
        first_by_match.setdefault(str(entry.get("match_id")), entry)

    current = {str(row.get("id")): row for row in repo.select_all(repo.MATCHES)}
    rows = []
    missing = []
    for match_id, entry in first_by_match.items():
        row = current.get(match_id)
        if not row:
            missing.append(match_id)
            continue
        rows.append(
            {
                "id": row["id"],
                "own_variant_id": row.get("own_variant_id"),
                "store_id": row.get("store_id"),
                "offer_id": row.get("offer_id"),
                "evidence": row.get("evidence") or {},
                "evidence_hash": row.get("evidence_hash"),
                "first_seen_scan_id": row.get("first_seen_scan_id"),
                "state": entry.get("previous_state"),
                "reason": entry.get("previous_reason"),
                "decision_detail": entry.get("previous_detail"),
                "confidence": entry.get("previous_confidence"),
                "system_rule": entry.get("previous_system_rule"),
            }
        )

    transitions = Counter(
        f"{current[str(e['match_id'])].get('state')} -> {e.get('previous_state')}"
        for e in first_by_match.values()
        if str(e.get("match_id")) in current
    )
    summary = {
        "mode": "APPLY" if args.apply else "DRY-RUN",
        "entries_read": len(entries),
        "rows_to_restore": len(rows),
        "unique_matches": len(first_by_match),
        "missing_matches": len(missing),
        "transitions": dict(transitions),
        "rollback_file": str(ROLLBACK),
    }
    if not args.apply:
        print(json.dumps(summary, indent=2))
        print("dry run: nothing written")
        return 0

    for start in range(0, len(rows), BATCH):
        repo.upsert_matches_bulk(rows[start : start + BATCH])
    repo.bump_data_epoch("step0d:revert")
    summary["restored"] = len(rows)
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
