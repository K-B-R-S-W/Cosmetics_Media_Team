"""The database kind constraint and the code constants must not drift."""

from __future__ import annotations

import re
from pathlib import Path

from config.competitor_check import CHECK_RUN_KIND, POST_REFRESH_KIND

BACKEND = Path(__file__).resolve().parents[1]
PROJECT = BACKEND.parent
MIGRATION = BACKEND / "db" / "migration_021_post_metric_snapshots.sql"


def _allowed_kinds() -> set[str]:
    text = MIGRATION.read_text(encoding="utf-8")
    match = re.search(r"CHECK\s*\(\s*kind\s+IN\s*\(([^)]*)\)\s*\)", text, re.IGNORECASE)
    assert match, "migration_021 must declare the competitor_check_runs kind CHECK"
    return set(re.findall(r"'([^']+)'", match.group(1)))


def test_constants_match_the_migration_constraint():
    allowed = _allowed_kinds()
    assert allowed == {"brand_check", "post_refresh"}
    assert CHECK_RUN_KIND in allowed
    assert POST_REFRESH_KIND in allowed


def test_backend_start_check_run_inserts_the_constant_kind():
    source = (BACKEND / "competitors" / "check_run.py").read_text(encoding="utf-8")
    assert '"kind": CHECK_RUN_KIND' in source


def test_frontend_check_route_inserts_the_constant_kind():
    source = (
        PROJECT / "frontend" / "src" / "app" / "api" / "competitors"
        / "check" / "route.js"
    ).read_text(encoding="utf-8")
    assert "kind: CHECK_RUN_KIND" in source
    assert 'kind: "competitor_check"' not in source
