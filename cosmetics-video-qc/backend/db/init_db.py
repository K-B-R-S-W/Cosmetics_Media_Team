import argparse
import os
import re
import sys
from pathlib import Path

import requests

from db.client import get_db
from db.seed import seed_competitors

REQUIRED_TABLES = [
    "videos",
    "analysis_jobs",
    "analysis_stages",
    "reports",
    "findings",
    "competitors",
    "competitor_posts",
    "own_posts",
    "platforms",
]

SCHEMA_PATH = Path(__file__).with_name("supabase_schema.sql")

# The schema file does not include migrations 021-023. The bootstrap applies them
# in this order, one transaction per file, and never automatically.
MIGRATION_PATHS = (
    Path(__file__).with_name("migration_021_post_metric_snapshots.sql"),
    Path(__file__).with_name("migration_022_social_kpi.sql"),
    Path(__file__).with_name("migration_023_post_snapshot_precision.sql"),
)
BOOTSTRAP_PATHS = (SCHEMA_PATH, *MIGRATION_PATHS)

# Functions this project calls at runtime. The two claim functions also carry the
# deploy gate: both refuse to hand out work while the settings key
# "__system_deploy_paused" is true (worker/deploy_gate.py writes that key).
REQUIRED_RPCS = (
    "record_presenter_match",
    "complete_presenter_registration",
    "cancel_analysis_job",
    "unlink_prediction_post",
    "claim_next_processing_job",
    "claim_next_scraper_run",
    "begin_reclaim_processing_job",
    "adopt_waiting_reclaim",
    "finish_reclaim_processing_job",
    "record_admin_auth_attempt",
    "apply_competitor_ad_identity_backfill",
)

VECTOR_EXTENSIONS = ("vector", "pgvector")

DEPLOY_GATE_KEY = "__system_deploy_paused"


def seed_deploy_gate(db=None) -> bool:
    """Insert the deploy-gate key once so a fresh database never pauses the worker.

    Idempotent: an existing row (paused or resumed) is never overwritten.
    """
    client = db or get_db()
    try:
        existing = client.table("settings").select("key").eq("key", DEPLOY_GATE_KEY).limit(1).execute()
        if existing.data:
            return False
        client.table("settings").insert({
            "key": DEPLOY_GATE_KEY,
            "value": {"paused": False},
            "description": "Deployment drain gate",
        }).execute()
        return True
    except Exception as exc:
        # A concurrent insert can win the race; that is still the desired state.
        sys.stderr.write(f"Deploy gate seed skipped: {exc}\n")
        return False


def init_db() -> bool:
    db = get_db()
    for table_name in REQUIRED_TABLES:
        try:
            db.table(table_name).select("id").limit(1).execute()
        except Exception as e:
            sys.stderr.write(f"Error checking table '{table_name}': {e}\n")
            return False

    seed_competitors()
    seed_deploy_gate(db)
    return True


def _expected_tables() -> list[str]:
    """Every table created by the schema plus migrations 021-023."""
    names: set[str] = set()
    for path in BOOTSTRAP_PATHS:
        sql = path.read_text(encoding="utf-8")
        names.update(
            name.lower()
            for name in re.findall(
                r"CREATE TABLE IF NOT EXISTS\s+(?:public\.)?([a-z_][a-z0-9_]*)",
                sql,
                re.IGNORECASE,
            )
        )
    return sorted(names)


def _expected_rpcs() -> list[str]:
    names: set[str] = set()
    for path in BOOTSTRAP_PATHS:
        sql = path.read_text(encoding="utf-8")
        names.update(
            name.lower()
            for name in re.findall(
                r"CREATE OR REPLACE FUNCTION\s+(?:public\.)?([a-z_][a-z0-9_]*)",
                sql,
                re.IGNORECASE,
            )
        )
    return sorted(names)


def _direct_dsn() -> str:
    return os.getenv("SUPABASE_DB_URL") or os.getenv("DATABASE_URL") or ""


def _connect(dsn: str):
    """Open a psycopg2 connection without ever echoing the DSN.

    A URI password that was not percent-encoded (for example a raw "@") makes
    libpq mis-parse the host, so the URI is split here and the parts are passed
    as keywords. The password itself is never printed or logged.
    """
    import psycopg2
    from urllib.parse import unquote, urlsplit

    if "://" not in dsn:
        return psycopg2.connect(dsn, connect_timeout=20)
    parts = urlsplit(dsn)
    return psycopg2.connect(
        host=parts.hostname,
        port=parts.port or 5432,
        dbname=(parts.path or "").lstrip("/") or "postgres",
        user=unquote(parts.username or ""),
        password=unquote(parts.password or ""),
        connect_timeout=20,
    )


def apply_sql(sql_file: str) -> bool:
    """Run one SQL file as a single script. Rolls back and prints the exact error on failure."""
    path = Path(sql_file)
    if not path.is_file():
        sys.stderr.write(f"SQL file not found: {path}\n")
        return False

    dsn = _direct_dsn()
    if not dsn:
        sys.stderr.write("SUPABASE_DB_URL is not set; cannot apply SQL.\n")
        return False

    sql = path.read_text(encoding="utf-8")
    # Files that carry their own BEGIN;/COMMIT; (like supabase_schema.sql) own the
    # transaction; anything else is wrapped in one here.
    manages_transaction = bool(re.search(r"(?im)^\s*BEGIN\s*;", sql)) and bool(
        re.search(r"(?im)^\s*COMMIT\s*;", sql)
    )

    connection = None
    try:
        connection = _connect(dsn)
        connection.autocommit = manages_transaction
        with connection.cursor() as cursor:
            cursor.execute(sql)
        if not manages_transaction:
            connection.commit()
        print(f"[OK] Applied {path.name} in one transaction.")
        return True
    except Exception as exc:
        if connection is not None:
            try:
                connection.rollback()
            except Exception:
                pass
        sys.stderr.write(f"[FAIL] {path.name} was not applied: {type(exc).__name__}: {exc}\n")
        return False
    finally:
        if connection is not None:
            connection.close()



def apply_migrations() -> bool:
    """Apply supabase_schema.sql then 021, 022, 023 in order, one transaction each.

    Never called automatically. A failed file stops the sequence so a later
    migration is not applied against a half-built schema.
    """
    for path in BOOTSTRAP_PATHS:
        print(f"[bootstrap] {path.name}")
        if not apply_sql(str(path)):
            sys.stderr.write(f"[bootstrap] stopped at {path.name}; later files were not applied.\n")
            return False
    print("[bootstrap] schema and migrations 021-023 applied.")
    return True


def _postgrest_spec() -> dict:
    url = os.getenv("SUPABASE_URL")
    key = os.getenv("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        raise RuntimeError(
            "Verification requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment."
        )
    response = requests.get(
        f"{url.rstrip('/')}/rest/v1/",
        headers={
            "apikey": key,
            "Authorization": f"Bearer {key}",
            "Accept": "application/openapi+json",
        },
        timeout=30,
    )
    response.raise_for_status()
    return response.json()


def _postgrest_inventory() -> tuple[dict[str, str], set[str]]:
    """Tables and RPCs exposed by PostgREST. RLS state is not visible this way."""
    spec = _postgrest_spec()
    tables: dict[str, str] = {}
    rpcs: set[str] = set()
    for path in spec.get("paths", {}):
        if path.startswith("/rpc/"):
            rpcs.add(path[len("/rpc/"):].lower())
        elif path != "/" and path.count("/") == 1:
            tables[path.lstrip("/").lower()] = "unknown"
    return tables, rpcs


def _postgres_inventory(dsn: str) -> tuple[dict[str, str], set[str], set[str]]:
    """Exact inventory from the catalog: tables + RLS, extensions, functions."""
    with _connect(dsn) as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT tablename, rowsecurity FROM pg_tables "
                "WHERE schemaname = 'public' ORDER BY tablename"
            )
            tables = {
                name.lower(): ("on" if enabled else "off")
                for name, enabled in cursor.fetchall()
            }
            cursor.execute("SELECT extname FROM pg_extension")
            extensions = {name.lower() for (name,) in cursor.fetchall()}
            cursor.execute(
                "SELECT p.proname FROM pg_proc p "
                "JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'"
            )
            functions = {name.lower() for (name,) in cursor.fetchall()}
    return tables, extensions, functions


def verify() -> bool:
    """Read-only check that supabase_schema.sql is live. Never seeds anything."""
    print("Schema verification")
    print(f"  schema file: {SCHEMA_PATH}")

    expected_tables = _expected_tables()
    expected_rpcs = _expected_rpcs()
    required_rpcs = sorted(set(REQUIRED_RPCS) | set(expected_rpcs))

    dsn = _direct_dsn()
    if dsn:
        tables, extensions, functions = _postgres_inventory(dsn)
        source = "postgres catalog"
    else:
        tables, functions = _postgrest_inventory()
        extensions = set()
        source = "PostgREST OpenAPI (no direct SQL connection)"

    print(f"  inspected via: {source}")
    print()

    missing: list[str] = []
    print(f"Tables ({len(expected_tables)} expected from the schema):")
    for name in expected_tables:
        state = tables.get(name)
        if state is None:
            missing.append(f"table {name}")
            print(f"  [MISSING] {name}")
            continue
        print(f"  [ok]      {name:<32} rls={state}")
        if state == "off":
            missing.append(f"table {name} has RLS disabled")
    unexpected = sorted(set(tables) - set(expected_tables))
    if unexpected:
        print(f"  note: {len(unexpected)} table(s) not in the schema: {', '.join(unexpected)}")
    print()

    if extensions:
        vector_ok = any(name in extensions for name in VECTOR_EXTENSIONS)
        state = "installed" if vector_ok else "MISSING"
        print(f"Vector extension: {state} (extensions: {', '.join(sorted(extensions))})")
        if not vector_ok:
            missing.append("vector extension")
    else:
        has_embeddings = "content_embeddings" in tables
        print(
            "Vector extension: not directly visible without SUPABASE_DB_URL "
            f"(content_embeddings table {'present' if has_embeddings else 'MISSING'})"
        )
        if not has_embeddings:
            missing.append("content_embeddings (pgvector)")
    print()

    print(f"RPCs ({len(required_rpcs)} required):")
    for name in required_rpcs:
        if name in functions:
            print(f"  [ok]      {name}")
        else:
            missing.append(f"rpc {name}")
            print(f"  [MISSING] {name}")
    print()
    print(
        "Deploy gate: enforced inside claim_next_processing_job and claim_next_scraper_run\n"
        "  (settings key __system_deploy_paused, toggled by worker/deploy_gate.py)"
    )
    print()

    if missing:
        print(f"RESULT: FAIL - {len(missing)} problem(s):")
        for item in missing:
            print(f"  - {item}")
        return False

    if not dsn:
        print("RESULT: PASS (RLS not verified: set SUPABASE_DB_URL for an exact RLS check)")
    else:
        print("RESULT: PASS")
    return True

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Verify and initialise Supabase tables.")
    parser.add_argument(
        "--verify",
        action="store_true",
        help="Read-only check of every table, RLS flag, the vector extension and the RPCs.",
    )
    parser.add_argument(
        "--apply",
        metavar="SQL_FILE",
        help="Run one SQL file over SUPABASE_DB_URL in a single transaction (rolls back on error).",
    )
    parser.add_argument(
        "--apply-migrations",
        action="store_true",
        help="Bootstrap supabase_schema.sql then migrations 021, 022, 023 in order (never automatic).",
    )
    args = parser.parse_args()

    if args.apply_migrations:
        sys.exit(0 if apply_migrations() else 1)

    if args.apply:
        sys.exit(0 if apply_sql(args.apply) else 1)

    if args.verify:
        try:
            verified = verify()
        except Exception as exc:
            sys.stderr.write(f"Verification error: {exc}\n")
            sys.exit(1)
        sys.exit(0 if verified else 1)

    success = init_db()
    if success:
        print("[OK] Supabase connection and tables verified.")
    else:
        sys.exit(1)
