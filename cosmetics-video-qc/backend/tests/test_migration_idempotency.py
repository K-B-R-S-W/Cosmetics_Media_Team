"""RUN 15 / F2-09: every migration from 014 up must be safe to re-run.

`docs/db-migrations.md` states the standing rule: migrations are additive/idempotent
and applied by hand. `migration_014_presenter_idempotency.sql` had a bare
`CREATE TABLE public.presenter_operations`, so a second application failed with
"relation already exists" — the one migration that broke the documented contract.

This test scans the folder rather than trusting one file, so a future migration that
forgets the guard fails here instead of in the owner's SQL editor.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

DB_DIR = Path(__file__).resolve().parents[1] / "db"

# 001-012 predate the documented rule (several are already applied in production);
# they are named in the RUN 15 report rather than rewritten. From 014 on, the rule holds.
FIRST_ENFORCED = 14


def _migrations_at_or_after(number: int) -> list[Path]:
    found = []
    for path in sorted(DB_DIR.glob("migration_*.sql")):
        if path.name.endswith("_down.sql"):
            continue
        match = re.match(r"migration_(\d+)_", path.name)
        if match and int(match.group(1)) >= number:
            found.append(path)
    return found


def _strip_comments(sql: str) -> str:
    return "\n".join(line for line in sql.splitlines() if not line.lstrip().startswith("--"))


def test_014_creates_its_table_only_if_missing():
    sql = _strip_comments((DB_DIR / "migration_014_presenter_idempotency.sql").read_text(encoding="utf-8"))
    creates = re.findall(r"CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w.]+)", sql, re.IGNORECASE)
    assert creates, "expected migration_014 to create a table"
    for statement in re.findall(r"CREATE\s+TABLE\s+[^;]+;", sql, re.IGNORECASE):
        assert re.match(r"CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS", statement, re.IGNORECASE), (
            f"migration_014 re-run would fail on: {statement.splitlines()[0].strip()}"
        )


@pytest.mark.parametrize("path", _migrations_at_or_after(FIRST_ENFORCED), ids=lambda p: p.name)
def test_every_object_creation_is_guarded(path: Path):
    sql = _strip_comments(path.read_text(encoding="utf-8"))

    for statement in re.findall(r"CREATE\s+(?:UNIQUE\s+)?INDEX\s+[^;]+;", sql, re.IGNORECASE):
        assert re.match(r"CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?IF\s+NOT\s+EXISTS",
                        statement, re.IGNORECASE), (
            f"{path.name}: index without IF NOT EXISTS: {statement.splitlines()[0].strip()}"
        )

    for statement in re.findall(r"CREATE\s+TABLE\s+[^;]+;", sql, re.IGNORECASE):
        assert re.match(r"CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS", statement, re.IGNORECASE), (
            f"{path.name}: table without IF NOT EXISTS: {statement.splitlines()[0].strip()}"
        )

    for statement in re.findall(r"ADD\s+CONSTRAINT\s+[^;]+;", sql, re.IGNORECASE):
        # Either it drops the constraint first (DROP ... IF EXISTS) or it is inside a
        # DO block that checks pg_constraint. Both are re-runnable.
        name = re.search(r"ADD\s+CONSTRAINT\s+([\w]+)", statement, re.IGNORECASE)
        assert name, f"{path.name}: could not read a constraint name from {statement[:60]}"
        guarded = (
            f"DROP CONSTRAINT IF EXISTS {name.group(1)}" in sql
            or "pg_constraint" in sql
        )
        assert guarded, (
            f"{path.name}: ADD CONSTRAINT {name.group(1)} has no DROP ... IF EXISTS guard"
        )


def test_the_migrations_folder_has_the_expected_shape():
    """Sanity: the scan is looking at real files, not an empty list."""
    files = _migrations_at_or_after(FIRST_ENFORCED)
    assert len(files) >= 15, f"only found {len(files)} migrations from 014 up"
    assert any(path.name.startswith("migration_014_") for path in files)
