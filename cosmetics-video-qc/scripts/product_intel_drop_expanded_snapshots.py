"""CHECKPOINT 9 A.2 - single-mode snapshot cleanup.

There is one matching mode. The only rows removed are the `expanded` rows in
`product_intel_snapshots` and `product_intel_price_snapshots`; no other row and
no match row is touched. A DELETE changes no timestamp, so the data epoch is
bumped in the same transaction.

Dry run by default.

Usage:
    python scripts/product_intel_drop_expanded_snapshots.py
    python scripts/product_intel_drop_expanded_snapshots.py --apply
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402
import psycopg2  # noqa: E402

load_dotenv(BACKEND / ".env")

TARGETS = ("public.product_intel_snapshots", "public.product_intel_price_snapshots")


def _conn():
    dsn = os.getenv("SUPABASE_DB_URL") or os.getenv("DATABASE_URL")
    if not dsn:
        raise SystemExit("no SUPABASE_DB_URL / DATABASE_URL in backend/.env")
    conn = psycopg2.connect(dsn)
    conn.autocommit = False
    return conn


def _count(cur, table: str) -> int:
    cur.execute(f"select count(*) from {table}")
    return int(cur.fetchone()[0])


def main() -> int:
    parser = argparse.ArgumentParser(description="Delete expanded snapshot rows.")
    parser.add_argument("--apply", action="store_true", help="perform the deletions")
    args = parser.parse_args()

    conn = _conn()
    cur = conn.cursor()
    try:
        before = {table: _count(cur, table) for table in TARGETS}
        expanded = {}
        for table in TARGETS:
            cur.execute(f"select count(*) from {table} where trust_mode = 'expanded'")
            expanded[table] = int(cur.fetchone()[0])
        print(json.dumps({"mode": "APPLY" if args.apply else "DRY-RUN", "before": before, "expanded_rows": expanded}, indent=2))

        if not args.apply:
            conn.rollback()
            return 0

        deleted = {}
        for table in TARGETS:
            cur.execute(f"delete from {table} where trust_mode = 'expanded'")
            deleted[table] = cur.rowcount
        cur.execute(
            "update public.product_intel_data_epoch "
            "set epoch = epoch + 1, reason = %s, bumped_at = now(), updated_at = now() "
            "where id = 1 returning epoch",
            ("strict_only:expanded snapshots removed",),
        )
        epoch_row = cur.fetchone()
        conn.commit()

        after_conn = _conn()
        after_cur = after_conn.cursor()
        after = {table: _count(after_cur, table) for table in TARGETS}
        after_conn.rollback()
        after_conn.close()
        print(
            json.dumps(
                {
                    "mode": "APPLY",
                    "deleted": deleted,
                    "after": after,
                    "epoch": epoch_row[0] if epoch_row else None,
                },
                indent=2,
            )
        )
        return 0
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
