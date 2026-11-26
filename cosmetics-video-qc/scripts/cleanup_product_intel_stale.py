"""CHECKPOINT 6 STEP A - Product Intel stale-row cleanup (dry-run by default).

Exactly two deletions, both approved at CHECKPOINT 5:

  a) stale ``barcode_conflict`` rows in ``product_intel_matches``. The stale
     condition is the one in FIRT_RUN_REPORT 5.1: a conflict row whose pair was
     never plausible, i.e. token score < 0.55 or contradictory sizes. The fixed
     matcher no longer creates these; they inflate the Review Queue.
  b) the 200 ``debug-bulk-*`` rows in ``product_intel_own_products`` written by a
     live bulk probe during the first run. They are confirmed to have no
     variants and no matches before anything is removed.

Nothing else is deleted or updated. Rows are removed in batches of about 5,000
ids, by primary key, with a count before, a count after, and an abort if the
"before" count drifted more than 1% from the approved 149,660.

Usage:
    python scripts/cleanup_product_intel_stale.py            # dry run
    python scripts/cleanup_product_intel_stale.py --apply    # delete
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

APPROVED_STALE = 149_660
STALE_TOLERANCE = 0.01
BATCH_SIZE = 5_000
DEBUG_HANDLE_PREFIX = "debug-bulk-%"

STALE_WHERE = """
    confidence = 'barcode_conflict'
    AND NOT (
        coalesce((evidence->'name'->>'score')::numeric, 0) >= 0.55
        AND (evidence->'size'->>'match') IS DISTINCT FROM 'false'
    )
"""


def _conn():
    dsn = os.getenv("SUPABASE_DB_URL") or os.getenv("DATABASE_URL")
    if not dsn:
        raise SystemExit("no SUPABASE_DB_URL / DATABASE_URL in backend/.env")
    conn = psycopg2.connect(dsn)
    conn.autocommit = False
    return conn


def _scalar(cur, query: str, params=None) -> int:
    cur.execute(query, params)
    return int(cur.fetchone()[0])


def _counts(cur) -> dict:
    return {
        "product_intel_matches": _scalar(cur, "select count(*) from public.product_intel_matches"),
        "product_intel_own_products": _scalar(
            cur, "select count(*) from public.product_intel_own_products"
        ),
        "stale_conflicts": _scalar(
            cur, f"select count(*) from public.product_intel_matches where {STALE_WHERE}"
        ),
        "debug_products": _scalar(
            cur,
            "select count(*) from public.product_intel_own_products where handle like %s",
            (DEBUG_HANDLE_PREFIX,),
        ),
    }


def _non_product_intel_counts(cur) -> dict:
    cur.execute("select tablename from pg_tables where schemaname='public' order by tablename")
    tables = [row[0] for row in cur.fetchall() if not row[0].startswith("product_intel_")]
    counts = {}
    for table in tables:
        cur.execute(f'select count(*) from public."{table}"')
        counts[table] = int(cur.fetchone()[0])
    return counts


def _debug_dependencies(cur) -> dict:
    cur.execute(
        """
        select count(*) from public.product_intel_own_variants v
        where v.own_product_id in (
            select id from public.product_intel_own_products where handle like %s
        )
        """,
        (DEBUG_HANDLE_PREFIX,),
    )
    variants = int(cur.fetchone()[0])
    cur.execute(
        """
        select count(*) from public.product_intel_matches m
        where m.own_variant_id in (
            select v.id from public.product_intel_own_variants v
            where v.own_product_id in (
                select id from public.product_intel_own_products where handle like %s
            )
        )
        """,
        (DEBUG_HANDLE_PREFIX,),
    )
    matches = int(cur.fetchone()[0])
    return {"variants": variants, "matches": matches}


def _delete_stale(cur, *, dry_run: bool) -> int:
    if dry_run:
        # Nothing is removed, so a batch loop would keep re-reading the same
        # rows; the exact count is the dry-run answer.
        return _scalar(
            cur, f"select count(*) from public.product_intel_matches where {STALE_WHERE}"
        )
    deleted = 0
    while True:
        # Ordered by primary key so each pass takes the next disjoint batch
        # after the previous one is deleted.
        cur.execute(
            f"select id from public.product_intel_matches where {STALE_WHERE} "
            "order by id limit %s",
            (BATCH_SIZE,),
        )
        ids = [row[0] for row in cur.fetchall()]
        if not ids:
            break
        cur.execute(
            "delete from public.product_intel_matches where id = any(%s::uuid[])", (ids,)
        )
        deleted += len(ids)
        print(f"  deleted batch: {len(ids)} (total {deleted})", flush=True)
    return deleted


def _delete_debug_products(cur, *, dry_run: bool) -> int:
    cur.execute(
        "select id from public.product_intel_own_products where handle like %s",
        (DEBUG_HANDLE_PREFIX,),
    )
    ids = [row[0] for row in cur.fetchall()]
    if not ids:
        return 0
    if dry_run:
        return len(ids)
    cur.execute(
        "delete from public.product_intel_own_products where id = any(%s::uuid[])", (ids,)
    )
    return len(ids)


def main() -> int:
    parser = argparse.ArgumentParser(description="Product Intel stale-row cleanup.")
    parser.add_argument("--apply", action="store_true", help="perform the deletions")
    args = parser.parse_args()
    dry_run = not args.apply

    conn = _conn()
    cur = conn.cursor()
    try:
        before = _counts(cur)
        dependencies = _debug_dependencies(cur)
        print(
            json.dumps(
                {
                    "mode": "APPLY" if args.apply else "DRY-RUN",
                    "before": before,
                    "debug_dependencies": dependencies,
                },
                indent=2,
            )
        )

        if dependencies["variants"] or dependencies["matches"]:
            print(
                "ABORT: debug products still have variants or matches; nothing deleted",
                file=sys.stderr,
            )
            conn.rollback()
            return 2

        drift = abs(before["stale_conflicts"] - APPROVED_STALE) / APPROVED_STALE
        if drift > STALE_TOLERANCE:
            print(
                f"ABORT: stale count {before['stale_conflicts']} differs from the approved "
                f"{APPROVED_STALE} by {drift * 100:.2f}% (limit 1%); nothing deleted",
                file=sys.stderr,
            )
            conn.rollback()
            return 3

        non_pi_before = _non_product_intel_counts(cur) if args.apply else None

        stale_deleted = _delete_stale(cur, dry_run=dry_run)
        debug_deleted = _delete_debug_products(cur, dry_run=dry_run)
        # A DELETE changes no timestamp, so the snapshot version must be bumped
        # in the same transaction as the deletions.
        if not dry_run and (stale_deleted or debug_deleted):
            cur.execute(
                "update public.product_intel_data_epoch "
                "set epoch = epoch + 1, reason = %s, bumped_at = now(), updated_at = now() "
                "where id = 1 "
                "returning epoch",
                (f"cleanup:{stale_deleted} conflicts,{debug_deleted} debug",),
            )
            bumped = cur.fetchone()
            print(f"data epoch bumped to {bumped[0] if bumped else 'missing row'}")

        if dry_run:
            conn.rollback()
            print(
                json.dumps(
                    {
                        "mode": "DRY-RUN",
                        "would_delete_stale_conflicts": stale_deleted,
                        "would_delete_debug_products": debug_deleted,
                        "committed": False,
                    },
                    indent=2,
                )
            )
            return 0

        conn.commit()

        after_conn = _conn()
        after_cur = after_conn.cursor()
        after = _counts(after_cur)
        non_pi_after = _non_product_intel_counts(after_cur)
        after_conn.rollback()
        after_conn.close()

        unchanged = {
            table: (non_pi_before.get(table), non_pi_after.get(table))
            for table in non_pi_after
            if non_pi_before.get(table) != non_pi_after.get(table)
        }
        print(
            json.dumps(
                {
                    "mode": "APPLY",
                    "deleted_stale_conflicts": stale_deleted,
                    "deleted_debug_products": debug_deleted,
                    "after": after,
                    "non_product_intel_changed": unchanged,
                    "committed": True,
                },
                indent=2,
            )
        )
        return 0 if not unchanged else 4
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
