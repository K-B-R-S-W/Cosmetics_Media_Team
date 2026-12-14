"""Migration 070 is additive and re-runnable; the music tables are service-role only."""

from __future__ import annotations

import re
from pathlib import Path

from db.migrate import destructive_reasons, discover, non_idempotent_reasons

DB_DIR = Path(__file__).resolve().parents[1] / "db"
NAME = "migration_070_trends_music.sql"


def _code() -> str:
    sql = (DB_DIR / NAME).read_text(encoding="utf-8")
    return "\n".join(line for line in sql.splitlines() if not line.strip().startswith("--"))


def test_discovered_and_passes_the_runner_scans():
    assert NAME in [m.name for m in discover(DB_DIR)]
    assert destructive_reasons(_code()) == []
    assert non_idempotent_reasons(_code()) == []


def test_only_creates_and_adds_never_changes_or_deletes_rows():
    # GRANT lists privileges (SELECT, INSERT, ...); only real statements matter here.
    code = "\n".join(line for line in _code().splitlines() if not line.startswith("GRANT"))
    assert not re.search(r"\b(DROP|TRUNCATE|DELETE\s+FROM|UPDATE\s+public|INSERT\s+INTO)\b", code)
    for create in re.findall(r"CREATE (?:UNIQUE )?(?:TABLE|INDEX)[^;]*?;", code, re.S):
        assert "IF NOT EXISTS" in create
    for alter in re.findall(r"ALTER TABLE public\.trend_items[^;]*;", code):
        assert "ADD COLUMN IF NOT EXISTS" in alter


def test_new_tables_are_locked_to_the_service_role():
    code = _code()
    for table in ("trend_music", "trend_sound_matches"):
        assert f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY" in code
        assert f"REVOKE ALL ON public.{table} FROM PUBLIC, anon, authenticated" in code
        assert f"ON public.{table} TO service_role" in code


# ---------------------------------------------------------------- migration 071 ---
NAME_071 = "migration_071_trends_music_clips.sql"


def _code_071() -> str:
    sql = (DB_DIR / NAME_071).read_text(encoding="utf-8")
    return "\n".join(line for line in sql.splitlines() if not line.strip().startswith("--"))


def test_071_is_additive_and_passes_the_runner_scans():
    code = _code_071()
    assert NAME_071 in [m.name for m in discover(DB_DIR)]
    assert destructive_reasons(code) == []
    assert non_idempotent_reasons(code) == []
    assert not re.search(r"\b(DROP|TRUNCATE|DELETE|UPDATE|INSERT)\b", code)
    for statement in re.findall(r"ALTER TABLE[^;]*;", code):
        assert "ADD COLUMN IF NOT EXISTS" in statement


def test_071_adds_the_columns_the_code_uses():
    code = _code_071()
    for column in ("sound_id", "clip_start_sec", "clip_end_sec", "sound_type", "reel_video_id",
                   "reel_platform", "reel_views", "sound_original", "sound_link"):
        assert f"ADD COLUMN IF NOT EXISTS {column} " in code, column
