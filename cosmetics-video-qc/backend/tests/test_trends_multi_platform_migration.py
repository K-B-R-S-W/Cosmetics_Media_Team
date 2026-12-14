"""Migration 068 is additive, idempotent and only touches trend_* tables."""

from __future__ import annotations

import re
from pathlib import Path

from db.migrate import destructive_reasons, discover, non_idempotent_reasons

DB_DIR = Path(__file__).resolve().parents[1] / "db"
MIGRATION = DB_DIR / "migration_068_trends_multi_platform.sql"


def _sql() -> str:
    return MIGRATION.read_text(encoding="utf-8")


def test_migration_is_discovered():
    assert "migration_068_trends_multi_platform.sql" in [m.name for m in discover(DB_DIR)]


def test_passes_runner_safety_scans():
    sql = _sql()
    assert destructive_reasons(sql) == []
    assert non_idempotent_reasons(sql) == []


def test_only_trend_tables_are_named():
    tables = set(re.findall(r"public\.([a-z_]+)", _sql()))
    assert tables
    assert all(name.startswith("trend_") for name in tables), tables


def test_new_tables_are_locked_down():
    sql = _sql()
    for table in ("trend_categories", "trend_item_snapshots"):
        assert f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY" in sql
        assert f"REVOKE ALL ON public.{table} FROM PUBLIC, anon, authenticated" in sql
        assert f"GRANT SELECT, INSERT, UPDATE, DELETE ON public.{table} TO service_role" in sql


def test_existing_rows_default_to_tiktok():
    sql = _sql()
    assert "platform TEXT NOT NULL DEFAULT 'tiktok'" in sql
    assert "category TEXT;" in sql  # NULL until matched: never guessed
