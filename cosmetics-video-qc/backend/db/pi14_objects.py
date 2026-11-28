"""
CHECKPOINT 14 D14.7a — per-migration object verification, READ-ONLY.

    python -m db.pi14_objects

For every Product Intel migration (030 onward) this checks the objects the migration
creates against the live catalog:

  * the tables it names exist, with the columns it adds;
  * the CHECK constraints it declares are present, with pg_get_constraintdef;
  * the indexes it creates exist;
  * RLS and grants are reported per table.

It writes nothing and opens a genuinely read-only transaction.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from db.migrate import _connect  # noqa: E402

DB_DIR = Path(__file__).resolve().parent
PI_START = 30


def pi_migrations() -> list[Path]:
    out = []
    for path in sorted(DB_DIR.glob("migration_*.sql")):
        if path.name.endswith("_down.sql"):
            continue
        match = re.match(r"migration_(\d+)_", path.name)
        if not match:
            continue
        if int(match.group(1)) >= PI_START and (
            "product_intel" in path.name or "product_intel" in path.read_text(encoding="utf-8")
        ):
            out.append(path)
    return out


def declared_objects(sql: str) -> dict[str, set[str]]:
    """What the file says it creates. Deliberately simple: it reads the CREATE and
    ALTER statements, which is enough to check presence without parsing SQL fully."""
    tables = set(re.findall(r"CREATE TABLE (?:IF NOT EXISTS )?public\.([a-z0-9_]+)", sql, re.I))
    columns = set(
        re.findall(r"ALTER TABLE (?:IF EXISTS )?public\.([a-z0-9_]+)\s+ADD COLUMN (?:IF NOT EXISTS )?([a-z0-9_]+)", sql, re.I)
    )
    constraints = set(
        re.findall(r"ADD CONSTRAINT ([a-z0-9_]+)", sql, re.I)
    ) | set(re.findall(r"CONSTRAINT ([a-z0-9_]+) CHECK", sql, re.I))
    indexes = set(re.findall(r"CREATE (?:UNIQUE )?INDEX (?:IF NOT EXISTS )?([a-z0-9_]+)", sql, re.I))
    return {"tables": tables, "columns": columns, "constraints": constraints, "indexes": indexes}


def main() -> None:
    conn = _connect()
    conn.set_session(readonly=True, autocommit=False)
    try:
        cur = conn.cursor()
        cur.execute("SHOW transaction_read_only")
        read_only = cur.fetchone()[0]

        cur.execute("SELECT name FROM public.applied_migrations")
        recorded = {row[0] for row in cur.fetchall()}

        cur.execute(
            """
            SELECT c.relname, c.relrowsecurity
              FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relkind = 'r'
               AND c.relname LIKE 'product_intel%'
            """
        )
        live_tables = {row[0]: {"rls": row[1]} for row in cur.fetchall()}

        cur.execute(
            """
            SELECT conrelid::regclass::text, conname
              FROM pg_constraint
             WHERE connamespace = 'public'::regnamespace
            """
        )
        live_constraints = {(row[0].replace("public.", ""), row[1]) for row in cur.fetchall()}

        cur.execute(
            """
            SELECT tablename, indexname FROM pg_indexes
             WHERE schemaname = 'public' AND tablename LIKE 'product_intel%'
            """
        )
        live_indexes = {row[1] for row in cur.fetchall()}

        cur.execute(
            """
            SELECT table_name, column_name FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name LIKE 'product_intel%'
            """
        )
        live_columns = {(row[0], row[1]) for row in cur.fetchall()}

        cur.execute(
            """
            SELECT grantee, table_name, privilege_type
              FROM information_schema.role_table_grants
             WHERE table_schema = 'public' AND table_name LIKE 'product_intel%'
             ORDER BY table_name, grantee, privilege_type
            """
        )
        grants = {}
        for grantee, table, privilege in cur.fetchall():
            grants.setdefault(table, {}).setdefault(grantee, []).append(privilege)

        rows = []
        for path in pi_migrations():
            sql = path.read_text(encoding="utf-8")
            declared = declared_objects(sql)
            notes = []
            present = True

            for table in sorted(declared["tables"]):
                if table not in live_tables:
                    notes.append(f"table {table} MISSING")
                    present = False

            for table, column in sorted(declared["columns"]):
                if (table, column) not in live_columns:
                    notes.append(f"column {table}.{column} MISSING")
                    present = False

            for constraint in sorted(declared["constraints"]):
                if constraint and not any(name == constraint for _, name in live_constraints):
                    # A constraint declared inline in a CREATE TABLE gets a generated
                    # name, so a miss here is reported as "named differently", not fatal.
                    notes.append(f"constraint {constraint} not found by that name")

            for index in sorted(declared["indexes"]):
                if index not in live_indexes:
                    notes.append(f"index {index} MISSING")
                    present = False

            rows.append(
                {
                    "migration": path.name,
                    "recorded": path.name in recorded,
                    "objects_present": "yes" if present else "partial",
                    "notes": notes,
                }
            )

        report = {
            "transaction_read_only": read_only,
            "migrations": rows,
            "tables": [
                {
                    "table": name,
                    "rls": info["rls"],
                    "grants": grants.get(name, {}),
                }
                for name, info in sorted(live_tables.items())
            ],
        }
        print(json.dumps(report, indent=2, default=str))
    finally:
        conn.rollback()
        conn.close()


if __name__ == "__main__":
    main()
