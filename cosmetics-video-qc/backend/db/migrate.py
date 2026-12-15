"""Safe, ledger-backed migration runner.

Default is a dry run. ``--apply`` executes only additive/idempotent, non-destructive
migrations in numeric order, one transaction each, and records the sha256 checksum
in ``public.applied_migrations`` (migration 025).

The tool never prints the connection string. It uses SUPABASE_DB_URL or
DATABASE_URL, so a service-role REST key alone cannot run DDL.
"""

from __future__ import annotations

import argparse
import getpass
import hashlib
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

from db.reviewed_migrations import (
    REVIEWED,
    describe_missing_numbers,
    missing_numbers,
    reviewed_for,
)

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT.parent / ".env")
LEDGER_TABLE = "public.applied_migrations"
LEDGER_MIGRATION = "migration_025_applied_migrations.sql"

DESTRUCTIVE_PATTERNS = [
    (re.compile(r"\bDROP\s+(?:TABLE|INDEX|VIEW|FUNCTION|POLICY|TRIGGER|EXTENSION|SCHEMA)\b", re.I), "DROP"),
    (re.compile(r"\bTRUNCATE\b", re.I), "TRUNCATE"),
    (re.compile(r"\bALTER\s+COLUMN\b[\s\S]{0,120}?\bTYPE\b", re.I), "ALTER COLUMN TYPE"),
    (re.compile(r"\bALTER\s+TABLE\b[\s\S]{0,160}?\bADD\s+CONSTRAINT\b", re.I), "ADD CONSTRAINT"),
    (re.compile(r"\bDELETE\s+FROM\b(?![\s\S]{0,120}?\bWHERE\b)", re.I), "DELETE without WHERE"),
    (re.compile(r"\bUPDATE\b[\s\S]{0,160}?\bSET\b(?![\s\S]{0,160}?\bWHERE\b)", re.I), "UPDATE without WHERE"),
]
CREATE_TABLE_RE = re.compile(r"\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([a-zA-Z0-9_]+)", re.I)
ADD_COLUMN_RE = re.compile(
    r"\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:public\.)?([a-zA-Z0-9_]+)\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)",
    re.I,
)
CREATE_INDEX_RE = re.compile(r"\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([a-zA-Z0-9_]+)", re.I)
CREATE_FUNCTION_RE = re.compile(
    r"\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?([a-zA-Z0-9_]+)", re.I
)


@dataclass(frozen=True)
class Migration:
    number: int
    name: str
    path: Path
    sql: str
    checksum: str


def checksum(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def discover(root: Path = ROOT) -> list[Migration]:
    migrations = []
    for path in root.glob("migration_*.sql"):
        name = path.name
        if name.endswith("_down.sql"):
            continue
        match = re.match(r"migration_(\d+)_", name)
        if not match:
            continue
        sql = path.read_text(encoding="utf-8")
        migrations.append(Migration(int(match.group(1)), name, path, sql, checksum(sql)))
    return sorted(migrations, key=lambda migration: (migration.number, migration.name))


def _scan_text(sql: str) -> str:
    """Remove SQL comments before safety scans so prose cannot trip the checks."""
    without_blocks = re.sub(r"/\*.*?\*/", " ", sql, flags=re.S)
    return re.sub(r"--[^\n]*", " ", without_blocks)


def destructive_reasons(sql: str) -> list[str]:
    text = _scan_text(sql)
    return [reason for pattern, reason in DESTRUCTIVE_PATTERNS if pattern.search(text)]


def non_idempotent_reasons(sql: str) -> list[str]:
    text = _scan_text(sql)
    reasons = []
    if re.search(r"\bCREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS\b)", text, re.I):
        reasons.append("CREATE TABLE without IF NOT EXISTS")
    if re.search(r"\bADD\s+COLUMN\s+(?!IF\s+NOT\s+EXISTS\b)", text, re.I):
        reasons.append("ADD COLUMN without IF NOT EXISTS")
    if re.search(r"\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?!IF\s+NOT\s+EXISTS\b)", text, re.I):
        reasons.append("CREATE INDEX without IF NOT EXISTS")
    return reasons


def strip_transaction_wrapper(sql: str) -> str:
    """Remove one leading BEGIN; and trailing COMMIT; so the runner owns the transaction."""
    text = sql.strip()
    text = re.sub(r"^\s*BEGIN\s*;\s*", "", text, count=1, flags=re.I)
    text = re.sub(r"\s*COMMIT\s*;\s*$", "", text, count=1, flags=re.I)
    if re.search(r"\b(?:COMMIT|ROLLBACK)\s*;", text, re.I):
        raise ValueError("migration contains an internal COMMIT/ROLLBACK")
    return text


def catalog_objects(sql: str) -> dict[str, list[str]]:
    return {
        "tables": sorted(set(CREATE_TABLE_RE.findall(sql))),
        "columns": [f"{table}.{column}" for table, column in ADD_COLUMN_RE.findall(sql)],
        "indexes": sorted(set(CREATE_INDEX_RE.findall(sql))),
        "functions": sorted(set(CREATE_FUNCTION_RE.findall(sql))),
    }


def _connect():
    dsn = os.getenv("SUPABASE_DB_URL") or os.getenv("DATABASE_URL")
    if not dsn:
        print(
            "No DDL connection: set SUPABASE_DB_URL or DATABASE_URL to a Postgres "
            "connection for the production project. The service-role REST key cannot run DDL.",
            file=sys.stderr,
        )
        raise SystemExit(2)
    import psycopg2

    return psycopg2.connect(dsn)


def ledger_exists(cur) -> bool:
    cur.execute("SELECT to_regclass(%s)", (LEDGER_TABLE,))
    return cur.fetchone()[0] is not None


def ledger_rows(cur) -> dict[str, dict]:
    if not ledger_exists(cur):
        return {}
    cur.execute(f"SELECT name, checksum, applied_at, applied_by, notes FROM {LEDGER_TABLE}")
    return {
        row[0]: {"checksum": row[1], "applied_at": row[2], "applied_by": row[3], "notes": row[4]}
        for row in cur.fetchall()
    }


def object_exists(cur, kind: str, name: str) -> bool:
    if kind == "tables":
        cur.execute("SELECT to_regclass(%s)", (f"public.{name}",))
        return cur.fetchone()[0] is not None
    if kind == "columns":
        table, column = name.split(".", 1)
        cur.execute(
            "SELECT 1 FROM information_schema.columns "
            "WHERE table_schema='public' AND table_name=%s AND column_name=%s",
            (table, column),
        )
        return cur.fetchone() is not None
    if kind == "indexes":
        cur.execute("SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname=%s", (name,))
        return cur.fetchone() is not None
    if kind == "functions":
        cur.execute(
            "SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace "
            "WHERE n.nspname='public' AND p.proname=%s LIMIT 1",
            (name,),
        )
        return cur.fetchone() is not None
    return False


def catalog_status(cur, migration: Migration) -> tuple[str, list[str]]:
    objects = catalog_objects(migration.sql)
    checks = [(kind, name) for kind, names in objects.items() for name in names]
    if not checks:
        return "unknown", []
    missing = [f"{kind}:{name}" for kind, name in checks if not object_exists(cur, kind, name)]
    if missing:
        return ("partial" if len(missing) < len(checks) else "not applied"), missing
    return "applied", []


def status_report(conn) -> list[dict]:
    cur = conn.cursor()
    ledger = ledger_rows(cur)
    report = []
    for migration in discover():
        row = ledger.get(migration.name)
        catalog, missing = catalog_status(cur, migration)
        if row:
            ledger_state = "applied" if row["checksum"] == migration.checksum else "checksum mismatch"
        else:
            ledger_state = "not recorded"
        report.append({
            "migration": migration.name,
            "ledger": ledger_state,
            "catalog": catalog,
            "missing": missing,
            "destructive": destructive_reasons(migration.sql),
        })
    return report


def print_status(conn) -> None:
    rows = status_report(conn)
    print(f"{'migration':60} {'ledger':16} {'catalog':14} destructive")
    for row in rows:
        print(
            f"{row['migration']:60} {row['ledger']:16} {row['catalog']:14} "
            f"{','.join(row['destructive']) or '-'}"
        )
        if row["missing"]:
            print(f"  missing: {', '.join(row['missing'][:8])}")


def apply_one(cur, migration: Migration, applied_by: str, *, reviewed: bool = False) -> None:
    # CHECKPOINT 14: `reviewed` is the caller's decision that this exact file is
    # pinned in db/reviewed_migrations.py (name AND checksum). Without this flag the
    # guard below re-refused every pinned migration and the allowlist could never
    # apply anything — a reviewed migration always raised before it ran. The default
    # keeps every other caller strict.
    if not reviewed:
        if destructive_reasons(migration.sql):
            raise RuntimeError(f"{migration.name}: destructive statement; refusing")
        if non_idempotent_reasons(migration.sql):
            raise RuntimeError(f"{migration.name}: not idempotent; refusing")
    body = strip_transaction_wrapper(migration.sql)
    cur.execute(body)
    cur.execute(
        f"INSERT INTO {LEDGER_TABLE} (name, checksum, applied_by, notes) VALUES (%s, %s, %s, %s)",
        (migration.name, migration.checksum, applied_by, "applied by db/migrate.py"),
    )


def apply_pending(
    conn,
    *,
    applied_by: str,
    bootstrap_ledger: bool = False,
    allow_reviewed: bool = False,
    only: str | None = None,
) -> int:
    cur = conn.cursor()
    has_ledger = ledger_exists(cur)
    if not has_ledger and not bootstrap_ledger:
        print(
            "Ledger is missing. Apply migration_025 first with --bootstrap-ledger, then "
            "backfill only migrations proven applied.",
            file=sys.stderr,
        )
        return 2
    if bootstrap_ledger:
        migration = next(
            (item for item in discover() if item.name == LEDGER_MIGRATION),
            None,
        )
        if migration is None:
            print("migration_025_applied_migrations.sql not found.", file=sys.stderr)
            return 2
        try:
            apply_one(cur, migration, applied_by)
            conn.commit()
            print(f"applied {migration.name}")
            return 0
        except Exception as exc:
            conn.rollback()
            print(f"FAILED {migration.name}: {type(exc).__name__}; rolled back", file=sys.stderr)
            return 1
    ledger = ledger_rows(cur) if has_ledger else {}
    applied = 0
    for migration in discover():
        if migration.name in ledger:
            continue
        # D14.7b: `--only NAME` applies exactly one named migration through this
        # same ledger-backed path. It exists because an earlier pending migration can
        # be a deliberate hold-out (031) whose own BEGIN/COMMIT cannot run inside the
        # runner's transaction; without this, asking for 049 also attempted 031.
        # The name must match a real file and must still be UNRECORDED.
        if only and migration.name != only:
            continue
        if not has_ledger and migration.name != LEDGER_MIGRATION:
            print(f"Refusing {migration.name}: ledger is missing.", file=sys.stderr)
            conn.rollback()
            return 2
        reasons = destructive_reasons(migration.sql)
        idempotent = non_idempotent_reasons(migration.sql)
        was_reviewed = False
        if (reasons or idempotent) and allow_reviewed:
            # W9: a file the scanner refuses may still run when a human has pinned
            # its exact bytes in reviewed_migrations. A changed file no longer
            # matches, so this cannot be used to run an unreviewed edit.
            reviewed = reviewed_for(migration.name, migration.checksum)
            if reviewed is not None:
                print(
                    f"applying reviewed {migration.name}: {'; '.join(reasons + idempotent)} "
                    f"allowed because the checksum is pinned"
                )
                reasons, idempotent = [], []
                was_reviewed = True
            else:
                print(
                    f"STOP {migration.name}: {'; '.join(reasons + idempotent)}. "
                    "Not applied: the file is not in the reviewed allowlist or its checksum changed.",
                    file=sys.stderr,
                )
                conn.rollback()
                return 3
        if reasons:
            print(f"STOP {migration.name}: {', '.join(reasons)}. Not applied.", file=sys.stderr)
            conn.rollback()
            return 3
        if idempotent:
            print(f"STOP {migration.name}: {', '.join(idempotent)}. Not applied.", file=sys.stderr)
            conn.rollback()
            return 3
        try:
            # `was_reviewed` tells apply_one the checksum-pinned decision was already
            # made here, so it must not re-refuse the very statements the allowlist
            # exists to permit.
            apply_one(cur, migration, applied_by, reviewed=was_reviewed)
            conn.commit()
            applied += 1
            print(f"applied {migration.name}")
        except Exception as exc:
            conn.rollback()
            print(f"FAILED {migration.name}: {type(exc).__name__}; rolled back", file=sys.stderr)
            return 1
        has_ledger = True
    return 0


def record_migration(conn, *, name: str, note: str, applied_by: str) -> int:
    """Record a migration proven applied by non-catalog evidence (RLS/index/no-op)."""
    cur = conn.cursor()
    if not ledger_exists(cur):
        print("Ledger is missing; bootstrap migration_025 first.", file=sys.stderr)
        return 2
    migration = next((item for item in discover() if item.name == name), None)
    if migration is None:
        print(f"Unknown migration: {name}", file=sys.stderr)
        return 2
    cur.execute(
        f"INSERT INTO {LEDGER_TABLE} (name, checksum, applied_by, notes) "
        "VALUES (%s, %s, %s, %s) ON CONFLICT (name) DO NOTHING",
        (migration.name, migration.checksum, applied_by, note),
    )
    conn.commit()
    print(f"recorded {migration.name}")
    return 0


def backfill(conn, *, applied_by: str) -> int:
    """Record only migrations whose every parsed object exists in the catalog."""
    cur = conn.cursor()
    if not ledger_exists(cur):
        print("Ledger is missing; bootstrap migration_025 first.", file=sys.stderr)
        return 2
    recorded = ledger_rows(cur)
    for migration in discover():
        if migration.name in recorded or migration.name == LEDGER_MIGRATION:
            continue
        catalog, missing = catalog_status(cur, migration)
        if catalog != "applied" or missing:
            continue
        cur.execute(
            f"INSERT INTO {LEDGER_TABLE} (name, checksum, applied_by, notes) VALUES (%s, %s, %s, %s)",
            (migration.name, migration.checksum, applied_by, "backfilled from catalog"),
        )
        conn.commit()
        print(f"backfilled {migration.name}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Ledger-backed SQL migration runner")
    parser.add_argument("--status", action="store_true", help="Read-only ledger + catalog report")
    parser.add_argument("--apply", action="store_true", help="Apply pending migrations (default is dry run)")
    parser.add_argument("--bootstrap-ledger", action="store_true", help="Apply migration_025 only")
    parser.add_argument("--backfill", action="store_true", help="Record catalog-proven migrations")
    parser.add_argument("--record", metavar="NAME", help="Record one migration proven by manual evidence")
    parser.add_argument("--note", default="", help="Evidence note for --record")
    parser.add_argument("--applied-by", default=(getpass.getuser() or "operator"))
    parser.add_argument(
        "--allow-reviewed",
        action="store_true",
        help="Allow the checksum-pinned allowlist in db/reviewed_migrations.py to run",
    )
    parser.add_argument(
        "--reviewed",
        action="store_true",
        help="Print the reviewed allowlist with live checksums (read-only, no connection)",
    )
    parser.add_argument(
        "--only",
        metavar="NAME",
        help="With --apply, apply only this one unrecorded migration (by file name)",
    )
    args = parser.parse_args(argv)

    if args.reviewed:
        # Read-only: prove each pinned checksum still matches the committed file.
        by_name = {migration.name: migration for migration in discover()}
        problems = 0
        for entry in REVIEWED:
            migration = by_name.get(entry.name)
            if migration is None:
                print(f"MISSING  {entry.name}")
                problems += 1
            elif migration.checksum != entry.checksum:
                print(f"CHANGED  {entry.name}: pinned {entry.checksum[:12]}, on disk {migration.checksum[:12]}")
                problems += 1
            else:
                print(f"ok       {entry.name}  ({entry.reason})")
        gaps = missing_numbers([migration.number for migration in discover()])
        if gaps:
            print(f"\nNumber gaps: {describe_missing_numbers(gaps)}")
        return 0 if problems == 0 else 1

    if args.record:
        if not args.note.strip():
            print("--record requires --note with the evidence.", file=sys.stderr)
            return 2
        conn = _connect()
        try:
            return record_migration(
                conn, name=args.record, note=args.note.strip(), applied_by=args.applied_by
            )
        finally:
            conn.close()

    if not (args.status or args.apply or args.bootstrap_ledger or args.backfill):
        print("Dry run. Pending migrations:")
        for migration in discover():
            reasons = destructive_reasons(migration.sql)
            flags = f" [{'/'.join(reasons)}]" if reasons else ""
            print(f"  {migration.name}{flags}")
        print("Use --status, --apply, --bootstrap-ledger, --backfill or --record.")
        return 0

    conn = _connect()
    try:
        from company_guard import CompanyMismatch, check_company_sql

        try:
            outcome = check_company_sql(conn)
        except CompanyMismatch as exc:
            print(str(exc), file=sys.stderr)
            return 3
        if outcome == "unlabelled" and (args.apply or args.bootstrap_ledger or args.backfill):
            print("Warning: this database has no company key yet (python -m db.company_init <company>).", file=sys.stderr)
        if args.status:
            print_status(conn)
            return 0
        if args.bootstrap_ledger:
            return apply_pending(conn, applied_by=args.applied_by, bootstrap_ledger=True)
        if args.backfill:
            return backfill(conn, applied_by=args.applied_by)
        if args.apply:
            if args.only:
                # Fail loudly on a typo rather than silently applying nothing.
                known = {migration.name for migration in discover()}
                if args.only not in known:
                    print(f"--only {args.only}: no such migration file.", file=sys.stderr)
                    return 2
            return apply_pending(
                conn,
                applied_by=args.applied_by,
                allow_reviewed=args.allow_reviewed,
                only=args.only,
            )
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
