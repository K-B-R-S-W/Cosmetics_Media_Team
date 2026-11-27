"""Remove duplicate system audit rows produced by an interrupted apply.

Only the exact case the earlier timeout created is touched: for one (match_id,
system_rule) pair with more than one system audit row, the OLDEST rows are
deleted and the newest kept. No human audit row is touched, and no pair with a
single audit row is touched.

Read-only by default. Pass --apply to delete.

    python scripts/product_intel_dedupe_audit.py
    python scripts/product_intel_dedupe_audit.py --apply
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402

BATCH = 500


def plan() -> dict[str, list[str]]:
    rows = repo.select_all(repo.REVIEW_DECISIONS)
    grouped: dict[tuple[str, str], list[dict]] = {}
    for row in rows:
        if str(row.get("reviewer_kind") or "") != "system":
            continue
        key = (str(row.get("match_id") or ""), str(row.get("system_rule") or ""))
        grouped.setdefault(key, []).append(row)
    doomed: dict[str, list[str]] = {}
    for _key, group in grouped.items():
        if len(group) < 2:
            continue
        ordered = sorted(group, key=lambda row: str(row.get("created_at") or ""))
        for row in ordered[:-1]:
            doomed.setdefault(str(row.get("match_id")), []).append(str(row.get("id")))
    return doomed


def main() -> int:
    parser = argparse.ArgumentParser(description="Dedupe system audit rows.")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    doomed = plan()
    total = sum(len(ids) for ids in doomed.values())
    print(f"duplicate system audit rows to remove: {total} across {len(doomed)} matches")
    if not args.apply:
        print("dry run: nothing deleted")
        return 0

    client = repo._client()  # noqa: SLF001 - one deliberate maintenance script
    removed = 0
    for match_id, ids in doomed.items():
        for start in range(0, len(ids), BATCH):
            chunk = ids[start : start + BATCH]
            repo._data(  # noqa: SLF001
                client.table(repo.REVIEW_DECISIONS).delete().in_("id", chunk).execute()
            )
            removed += len(chunk)
    repo.bump_data_epoch("auto_rules:dedupe_audit")
    print(f"removed {removed} duplicate system audit rows; epoch bumped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
