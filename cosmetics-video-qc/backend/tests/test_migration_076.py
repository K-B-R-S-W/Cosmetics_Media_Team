"""Migration 076 removes only the old one-forecast-per-job index."""

import re
from pathlib import Path

from db.migrate import catalog_objects, checksum, destructive_reasons, discover, non_idempotent_reasons
from db.reviewed_migrations import reviewed_for

DB_DIR = Path(__file__).resolve().parents[1] / "db"
NAME = "migration_076_drop_old_prediction_index.sql"


def test_it_only_drops_the_old_index_and_can_never_be_backfilled():
    sql = (DB_DIR / NAME).read_text(encoding="utf-8")
    code = "\n".join(line for line in sql.splitlines() if not line.strip().startswith("--"))
    assert NAME in [m.name for m in discover(DB_DIR)]
    assert re.findall(r"DROP INDEX IF EXISTS (\S+);", code) == ["public.uq_prediction_runs_automated_job_id"]
    assert not any(catalog_objects(sql).values()), "a created object would let backfill skip this file"
    assert not re.search(r"\b(DELETE|UPDATE|INSERT|TRUNCATE|ALTER|CREATE)\b", code)
    assert destructive_reasons(code) == ["DROP"] and non_idempotent_reasons(code) == []
    assert reviewed_for(NAME, checksum(sql)) is not None


def test_the_fresh_schema_never_creates_the_old_index():
    assert "uq_prediction_runs_automated_job_id" not in (DB_DIR / "supabase_schema.sql").read_text(encoding="utf-8")
