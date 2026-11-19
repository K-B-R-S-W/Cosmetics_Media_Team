from __future__ import annotations

from pathlib import Path

import pytest

from db import migrate


def test_discover_is_numeric_and_excludes_down_files():
    names = [migration.name for migration in migrate.discover()]
    assert names == sorted(names, key=lambda name: int(name.split("_")[1]))
    assert all(not name.endswith("_down.sql") for name in names)
    assert "migration_025_applied_migrations.sql" in names


def test_destructive_scanner_flags_drop_truncate_and_unbounded_writes():
    assert "DROP" in migrate.destructive_reasons("DROP TABLE public.x;")
    assert "TRUNCATE" in migrate.destructive_reasons("TRUNCATE public.x;")
    assert "DELETE without WHERE" in migrate.destructive_reasons("DELETE FROM public.x;")
    assert "UPDATE without WHERE" in migrate.destructive_reasons("UPDATE public.x SET a=1;")
    assert migrate.destructive_reasons(
        "UPDATE public.x SET a=1 WHERE id = '00000000-0000-4000-8000-000000000000';"
    ) == []


def test_non_idempotent_scanner():
    assert migrate.non_idempotent_reasons("CREATE TABLE public.x (id int);")
    assert migrate.non_idempotent_reasons("CREATE TABLE IF NOT EXISTS public.x (id int);") == []
    assert migrate.non_idempotent_reasons("CREATE INDEX IF NOT EXISTS x_idx ON public.x (id);") == []


def test_safety_scanners_ignore_comments():
    sql = "-- Plain CREATE INDEX (not CONCURRENTLY)\nCREATE INDEX IF NOT EXISTS x_idx ON public.x (id);"
    assert migrate.non_idempotent_reasons(sql) == []
    assert migrate.destructive_reasons("-- DROP TABLE is only mentioned here\nSELECT 1;") == []


def test_transaction_wrapper_is_removed_and_internal_commit_is_refused():
    assert migrate.strip_transaction_wrapper("BEGIN;\nSELECT 1;\nCOMMIT;") == "SELECT 1;"
    with pytest.raises(ValueError):
        migrate.strip_transaction_wrapper("SELECT 1; COMMIT; SELECT 2; COMMIT;")


def test_catalog_objects_are_parsed():
    objects = migrate.catalog_objects(
        "CREATE TABLE IF NOT EXISTS public.t (id int);"
        "ALTER TABLE public.t ADD COLUMN IF NOT EXISTS name text;"
        "CREATE INDEX IF NOT EXISTS t_name_idx ON public.t(name);"
        "CREATE OR REPLACE FUNCTION public.f() RETURNS void LANGUAGE sql AS 'SELECT 1';"
    )
    assert objects == {
        "tables": ["t"],
        "columns": ["t.name"],
        "indexes": ["t_name_idx"],
        "functions": ["f"],
    }


class FakeCursor:
    def __init__(self):
        self.sql = []
        self.applied = []

    def execute(self, query, params=None):
        self.sql.append((query, params))
        if query.startswith("INSERT INTO public.applied_migrations"):
            self.applied.append(params)
        return self

    def fetchone(self):
        return (None,)

    def fetchall(self):
        return []


class FakeConnection:
    def __init__(self):
        self.cursor_obj = FakeCursor()
        self.commits = 0
        self.rollbacks = 0

    def cursor(self):
        return self.cursor_obj

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1


def test_apply_one_executes_and_records_the_checksum():
    body = "CREATE TABLE IF NOT EXISTS public.t (id int);"
    migration = migrate.Migration(
        900, "migration_900_test.sql", Path("migration_900_test.sql"), body, migrate.checksum(body)
    )
    conn = FakeConnection()
    migrate.apply_one(conn.cursor(), migration, "operator")
    assert conn.cursor_obj.sql[0][0].startswith("CREATE TABLE")
    assert conn.cursor_obj.applied
    assert conn.cursor_obj.applied[0][1] == migrate.checksum(body)


def test_apply_one_refuses_a_destructive_migration_before_touching_it():
    body = "DROP TABLE public.t;"
    migration = migrate.Migration(
        901, "migration_901_test.sql", Path("migration_901_test.sql"), body, migrate.checksum(body)
    )
    conn = FakeConnection()
    with pytest.raises(RuntimeError, match="destructive"):
        migrate.apply_one(conn.cursor(), migration, "operator")
    assert conn.cursor_obj.sql == []
