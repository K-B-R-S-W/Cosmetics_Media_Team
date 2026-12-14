"""Migration 069 only inserts default sources, safely and re-runnably."""

from __future__ import annotations

import re
from pathlib import Path

from db.migrate import destructive_reasons, discover, non_idempotent_reasons
from trends.constants import SEED_KINDS_BY_PLATFORM

DB_DIR = Path(__file__).resolve().parents[1] / "db"
NAME = "migration_069_trends_instagram_facebook.sql"


def _sql() -> str:
    return (DB_DIR / NAME).read_text(encoding="utf-8")


def test_discovered_and_passes_the_runner_scans():
    assert NAME in [m.name for m in discover(DB_DIR)]
    assert destructive_reasons(_sql()) == []
    assert non_idempotent_reasons(_sql()) == []


def test_only_inserts_into_trend_seeds_with_on_conflict():
    sql = _sql()
    code = "\n".join(line for line in sql.splitlines() if not line.strip().startswith("--"))
    assert re.findall(r"\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE)\b", code) == ["INSERT"]
    assert "ON CONFLICT (term, kind) DO NOTHING" in code
    assert set(re.findall(r"public\.([a-z_]+)", code)) == {"trend_seeds"}


def test_seed_kinds_match_the_python_constants_and_instagram_words_are_single():
    code = _sql()
    rows = re.findall(r"\('([^']+)',\s*'([a-z_]+)',\s*TRUE,\s*'([a-z]+)'", code)
    assert len(rows) == 11
    for term, kind, platform in rows:
        assert kind in SEED_KINDS_BY_PLATFORM[platform], (term, kind)
        if platform == "instagram":
            assert re.fullmatch(r"[a-z0-9]+", term), f"Instagram keywords are one word: {term}"
