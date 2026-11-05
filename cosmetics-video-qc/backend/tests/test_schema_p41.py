"""P4.1 — schema guards for the verified links and the snapshot tables.

The migration itself is SQL, so this test reads the schema file and asserts the
statements are additive and never destructive: ADD COLUMN IF NOT EXISTS, no DROP,
no DELETE, the old settings key stays readable, and every new table is locked down.
"""

from __future__ import annotations

import re
from pathlib import Path

SCHEMA = Path(__file__).resolve().parents[1] / "db" / "supabase_schema.sql"


def _sql() -> str:
    return SCHEMA.read_text(encoding="utf-8")


_HEADER_RE = re.compile(r"^-- \d+\. .*$", re.MULTILINE)


def _section(number: int) -> str:
    """One numbered section of the schema file (up to the next section header)."""
    sql = _sql()
    matches = list(_HEADER_RE.finditer(sql))
    for index, match in enumerate(matches):
        if match.group(0).startswith(f"-- {number}. "):
            end = matches[index + 1].start() if index + 1 < len(matches) else len(sql)
            return sql[match.start() : end]
    raise AssertionError(f"section {number} is missing")


def test_the_verified_link_columns_are_additive():
    section = _section(16)
    for column in ("profile_url TEXT", "facebook_page_id TEXT", "verified_at TIMESTAMPTZ"):
        assert f"ALTER TABLE competitors ADD COLUMN IF NOT EXISTS {column};" in section
    assert not re.search(r"\bDROP\s+(TABLE|COLUMN)", section, re.IGNORECASE)
    assert not re.search(r"\bDELETE\s+FROM", section, re.IGNORECASE)


def test_the_facebook_urls_setting_is_migrated_and_still_readable():
    section = _section(16)
    assert "'facebook_urls'" in section, "the old setting is the migration source"
    assert "SET profile_url = entry.url" in section
    assert "(profile_url IS NULL OR profile_url = '')" in section, "never overwrite a saved link"
    # The old setting is only read, never deleted.
    assert not re.search(r"DELETE\s+FROM\s+settings", section, re.IGNORECASE)


def test_the_snapshot_tables_are_locked_down():
    section = _section(17)
    for table in ("competitor_ad_snapshots", "competitor_profile_snapshots"):
        assert f"CREATE TABLE IF NOT EXISTS {table}" in section
        assert f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;" in section
        assert f"REVOKE ALL ON {table} FROM PUBLIC, anon, authenticated;" in section
        assert f"GRANT ALL ON {table} TO postgres, service_role;" in section
    assert "ADD COLUMN IF NOT EXISTS metrics JSONB" in section
    assert "ADD COLUMN IF NOT EXISTS raw_json JSONB" in section
    assert "capture_id UUID NOT NULL" in section


def test_usage_events_gained_the_stage_tag():
    assert "ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS stage TEXT;" in _sql()
