"""Migration 054 adds the Trends progress columns, additively and idempotently.

The worker tolerates the migration NOT being applied (``trends/progress.py``
disables itself on the missing-column error and the scan completes), so this file
pins the SQL side: the runner accepts it, every added column is guarded, and only
``public.trend_runs`` is named.
"""

from __future__ import annotations

from pathlib import Path

from db.migrate import (
    catalog_objects,
    destructive_reasons,
    discover,
    non_idempotent_reasons,
)

DB_DIR = Path(__file__).resolve().parents[1] / "db"
MIGRATION = DB_DIR / "migration_054_trend_run_progress.sql"
DOWN = DB_DIR / "migration_054_trend_run_progress_down.sql"

PROGRESS_COLUMNS = (
    "progress_phase",
    "progress_items",
    "progress_expected",
    "progress_updated_at",
)


def _sql() -> str:
    return MIGRATION.read_text(encoding="utf-8")


def test_the_migration_is_discovered_in_numeric_order():
    names = [migration.name for migration in discover(DB_DIR)]
    assert "migration_054_trend_run_progress.sql" in names
    # And it sorts after the previous migration (discover() sorts by number).
    assert names.index("migration_054_trend_run_progress.sql") > names.index(
        "migration_053_product_intel_brightdata_budget.sql"
    )


def test_the_runner_safety_scans_accept_it():
    sql = _sql()
    assert destructive_reasons(sql) == []
    assert non_idempotent_reasons(sql) == []


def test_all_four_columns_are_added_guarded():
    sql = _sql().upper()
    for column in PROGRESS_COLUMNS:
        assert f"ADD COLUMN IF NOT EXISTS {column.upper()}" in sql, column
    # The runner's column catalog must see them, which is how a re-run is a no-op.
    objects = catalog_objects(_sql())
    found = {entry.split(".", 1)[1] for entry in objects["columns"]}
    assert set(PROGRESS_COLUMNS) <= found


def test_only_trend_runs_is_named():
    sql = _sql()
    assert "public.trend_runs" in sql
    for forbidden in (
        "trend_items",
        "trend_seeds",
        "scraper_runs",
        "competitors",
        "product_intel",
        "public.settings",
        "analysis_jobs",
    ):
        assert forbidden not in sql, forbidden


def test_the_columns_are_nullable_with_no_default_and_no_backfill():
    # Scanned WITHOUT comments, so the prose above cannot satisfy or trip a check.
    sql = _strip_comments(_sql()).upper()
    for column in PROGRESS_COLUMNS:
        statement = sql.split(f"ADD COLUMN IF NOT EXISTS {column.upper()}")[1].split(";")[0]
        assert "NOT NULL" not in statement, column
    # Additive only: no default to backfill, no row touched.
    assert "DEFAULT" not in sql
    assert "UPDATE " not in sql
    assert "DELETE " not in sql


def _strip_comments(sql: str) -> str:
    return "\n".join(line for line in sql.splitlines() if not line.lstrip().startswith("--"))


def test_the_down_file_drops_only_the_four_columns():
    down = DOWN.read_text(encoding="utf-8")
    for column in PROGRESS_COLUMNS:
        assert f"DROP COLUMN IF EXISTS {column}" in down
    assert "DROP TABLE" not in down
