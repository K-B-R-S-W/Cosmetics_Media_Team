"""
CHECKPOINT 14 D14.7a — run the READ-ONLY database check.

    python -m db.pi14_db_check

Nothing here writes. It executes only the SELECTs in `pi14_db_check.sql`, plus a
filesystem listing of the migration files, and prints one combined report as JSON
and as a readable table.

Kept as a module (not a shell one-liner) so the output is reproducible and can be
re-run by the owner after applying 049.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from db.migrate import _connect  # noqa: E402  (the same DSN the write path uses)

DB_DIR = Path(__file__).resolve().parent


def migration_files() -> list[dict[str, object]]:
    """Every migration file, and every down script, with its number and name."""
    out = []
    for path in sorted(DB_DIR.glob("migration_*.sql")):
        name = path.name
        if name.endswith("_down.sql"):
            continue
        match = re.match(r"migration_(\d+)_(.*)\.sql$", name)
        out.append(
            {
                "number": int(match.group(1)) if match else None,
                "name": name,
                "slug": match.group(2) if match else name,
                "has_down": (DB_DIR / name.replace(".sql", "_down.sql")).exists(),
                "bytes": path.stat().st_size,
            }
        )
    return out


def run() -> dict[str, object]:
    conn = _connect()
    # A real read-only transaction: every statement runs inside it, so a write would
    # raise instead of succeeding. `SET SESSION CHARACTERISTICS` was the wrong tool —
    # it does not apply to the already-open transaction psycopg2 starts, which is why
    # an earlier run reported transaction_read_only = "off".
    conn.set_session(readonly=True, autocommit=False)
    report: dict[str, object] = {"migration_files": migration_files()}
    try:
        with conn.cursor() as cur:
            cur.execute("SHOW transaction_read_only")
            report["transaction_read_only"] = cur.fetchone()[0]

            cur.execute(
                "SELECT name, applied_at::text, applied_by, notes"
                "  FROM public.applied_migrations ORDER BY name"
            )
            report["ledger"] = [
                {"name": r[0], "applied_at": r[1], "applied_by": r[2], "notes": r[3]}
                for r in cur.fetchall()
            ]

            cur.execute(
                """
                SELECT c.relname, count(a.attname)
                  FROM pg_class c
                  JOIN pg_namespace n ON n.oid = c.relnamespace
                  LEFT JOIN pg_attribute a
                    ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                 WHERE n.nspname = 'public' AND c.relkind = 'r'
                   AND c.relname LIKE 'product_intel%'
                 GROUP BY c.relname ORDER BY c.relname
                """
            )
            report["pi_tables"] = [
                {"table": r[0], "columns": int(r[1])} for r in cur.fetchall()
            ]

            cur.execute(
                """
                SELECT conname, pg_get_constraintdef(oid)
                  FROM pg_constraint
                 WHERE conrelid = 'public.product_intel_snapshots'::regclass
                 ORDER BY conname
                """
            )
            report["snapshot_constraints"] = [
                {"name": r[0], "definition": r[1]} for r in cur.fetchall()
            ]

            cur.execute(
                """
                SELECT column_name, data_type, is_nullable
                  FROM information_schema.columns
                 WHERE table_schema = 'public'
                   AND table_name = 'product_intel_offers'
                   AND column_name IN ('image_url','gtin','barcode','size_text')
                 ORDER BY column_name
                """
            )
            report["offers_columns"] = [
                {"column": r[0], "type": r[1], "nullable": r[2]} for r in cur.fetchall()
            ]

            cur.execute(
                "SELECT kind, trust_mode, count(*)"
                "  FROM public.product_intel_snapshots"
                " GROUP BY kind, trust_mode ORDER BY kind, trust_mode"
            )
            report["snapshot_rows"] = [
                {"kind": r[0], "trust_mode": r[1], "rows": int(r[2])}
                for r in cur.fetchall()
            ]

            counts = {}
            for entity, table in (
                ("products", "product_intel_own_products"),
                ("variants", "product_intel_own_variants"),
                ("offers", "product_intel_offers"),
                ("matches", "product_intel_matches"),
                ("stores", "product_intel_stores"),
                ("store_scans", "product_intel_store_scans"),
                ("events", "product_intel_events"),
            ):
                cur.execute(f"SELECT count(*) FROM public.{table}")
                counts[entity] = int(cur.fetchone()[0])
            report["row_counts"] = counts

            cur.execute(
                """
                SELECT c.relname, c.relrowsecurity, count(p.polname)
                  FROM pg_class c
                  JOIN pg_namespace n ON n.oid = c.relnamespace
                  LEFT JOIN pg_policy p ON p.polrelid = c.oid
                 WHERE n.nspname = 'public' AND c.relname LIKE 'product_intel%'
                   AND c.relkind = 'r'
                 GROUP BY c.relname, c.relrowsecurity
                 ORDER BY c.relname
                """
            )
            report["rls"] = [
                {"table": r[0], "rls_enabled": r[1], "policies": int(r[2])}
                for r in cur.fetchall()
            ]

            cur.execute(
                """
                SELECT tablename, indexname FROM pg_indexes
                 WHERE schemaname = 'public' AND tablename LIKE 'product_intel%'
                 ORDER BY tablename, indexname
                """
            )
            report["indexes"] = [
                {"table": r[0], "index": r[1]} for r in cur.fetchall()
            ]
    finally:
        conn.rollback()
        conn.close()

    report["summary"] = summarise(report)
    return report


def summarise(report: dict[str, object]) -> dict[str, object]:
    """Compare the files with the ledger and flag every mismatch."""
    files = {item["name"] for item in report.get("migration_files", [])}
    applied = {item["name"] for item in report.get("ledger", [])}
    tables = {item["table"] for item in report.get("pi_tables", [])}

    return {
        "migration_files": len(files),
        "ledger_rows": len(applied),
        # A file on disk the ledger does not record: present but not applied, OR a
        # file written since the last apply. Both need a decision, never a guess.
        "files_not_in_ledger": sorted(files - applied),
        # A ledger row with no file: the schema claims a migration the repo lost.
        "ledger_without_file": sorted(applied - files),
        "pi_tables_found": sorted(tables),
        "dashboard_section_allowed": any(
            "dashboard_section" in (row.get("definition") or "")
            for row in report.get("snapshot_constraints", [])
        ),
    }


def main() -> None:
    report = run()
    print(json.dumps(report, indent=2, default=str))


if __name__ == "__main__":
    main()
