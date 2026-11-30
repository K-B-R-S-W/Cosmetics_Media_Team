"""The migration is additive, idempotent, and touches only trend_* tables."""

from __future__ import annotations

from pathlib import Path

from db.migrate import discover, destructive_reasons, non_idempotent_reasons

DB_DIR = Path(__file__).resolve().parents[1] / "db"
MIGRATION = DB_DIR / "migration_050_trends.sql"


def _sql() -> str:
    return MIGRATION.read_text(encoding="utf-8")


def test_migration_exists_and_is_discovered():
    names = [migration.name for migration in discover(DB_DIR)]
    assert "migration_050_trends.sql" in names


def test_migration_passes_the_runner_safety_scans():
    sql = _sql()
    assert destructive_reasons(sql) == []
    assert non_idempotent_reasons(sql) == []


def test_every_create_is_guarded_by_if_not_exists():
    sql = _sql().upper()
    # No unguarded CREATE TABLE / INDEX survives the scan above, but assert the
    # literal strings so a future edit reads clearly.
    assert "CREATE TABLE IF NOT EXISTS" in sql
    assert "CREATE INDEX IF NOT EXISTS" in sql
    assert "CREATE UNIQUE INDEX IF NOT EXISTS" in sql


def test_only_trend_tables_are_named():
    sql = _sql()
    for table in ("trend_seeds", "trend_runs", "trend_items"):
        assert table in sql
    # No existing table is referenced anywhere in the migration.
    for forbidden in (
        "scraper_runs",
        "competitors",
        "analysis_jobs",
        "product_intel",
        "videos ",
        "public.settings",
    ):
        assert forbidden not in sql, forbidden


def test_rls_and_grants_mirror_the_existing_lockdown():
    sql = _sql()
    for table in ("trend_seeds", "trend_runs", "trend_items"):
        assert f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY" in sql
        assert f"REVOKE ALL ON public.{table} FROM PUBLIC, anon, authenticated" in sql
        assert f"GRANT SELECT, INSERT, UPDATE, DELETE ON public.{table} TO service_role" in sql


def test_seeds_are_the_eight_search_queries_and_no_hashtags():
    sql = _sql()
    for term in (
        "beauty advisor skit",
        "makeup counter skit",
        "retail worker skit beauty",
        "funnyretail",
        "retailtiktok beauty",
        "memecut skincare",
        "skincare meme",
        "cosmetics shop funny",
    ):
        assert f"('{term}'" in sql
    assert "'hashtag'" not in sql
    assert sql.count("'search', TRUE") == 8


def test_down_file_drops_only_the_three_tables():
    down = (DB_DIR / "migration_050_trends_down.sql").read_text(encoding="utf-8")
    assert "DROP TABLE IF EXISTS public.trend_items" in down
    assert "DROP TABLE IF EXISTS public.trend_runs" in down
    assert "DROP TABLE IF EXISTS public.trend_seeds" in down
    for forbidden in ("scraper_runs", "competitors", "product_intel", "analysis_jobs"):
        assert forbidden not in down
