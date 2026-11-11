"""V1 Part 4b — the schema + 021/022/023 bootstrap order and read-only verify."""

from __future__ import annotations

from unittest.mock import patch

from db import init_db


class FakeCursor:
    def __init__(self, recorder, fail_at):
        self.recorder = recorder
        self.fail_at = fail_at

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False

    def execute(self, sql):
        self.recorder.append(sql)
        if self.fail_at is not None and len(self.recorder) == self.fail_at:
            raise RuntimeError("mocked SQL failure")


class FakeConnection:
    autocommit = False

    def __init__(self, recorder, fail_at):
        self.recorder = recorder
        self.fail_at = fail_at
        self.commits = 0
        self.rollbacks = 0
        self.closed = False

    def cursor(self):
        return FakeCursor(self.recorder, self.fail_at)

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1

    def close(self):
        self.closed = True


def _run(recorder, fail_at=None):
    connections = []

    def connect(_dsn):
        connection = FakeConnection(recorder, fail_at)
        connections.append(connection)
        return connection

    with patch("db.init_db._direct_dsn", return_value="postgresql://example/db"), \
         patch("db.init_db._connect", side_effect=connect):
        return init_db.apply_migrations(), connections


def test_bootstrap_order_is_schema_then_021_then_022_then_023():
    recorder: list[str] = []
    ok, connections = _run(recorder)

    assert ok is True
    assert len(recorder) == 4
    assert len(connections) == 4
    assert "CREATE TABLE IF NOT EXISTS public.post_metric_snapshots" in recorder[1]
    assert "CREATE TABLE IF NOT EXISTS public.kpi_targets" in recorder[2]
    assert "ALTER TABLE public.post_metric_snapshots" in recorder[3]


def test_a_failed_file_stops_the_sequence():
    recorder: list[str] = []
    ok, connections = _run(recorder, fail_at=2)

    assert ok is False
    assert len(recorder) == 2
    assert len(connections) == 2
    assert connections[-1].rollbacks == 1


def test_verify_expects_the_migration_tables():
    expected = set(init_db._expected_tables())
    assert {"post_metric_snapshots", "post_watchlist", "kpi_targets", "kpi_imports", "kpi_manual_metrics"} <= expected


def test_verify_reports_a_missing_migration_table(capsys):
    tables = {name: "on" for name in init_db._expected_tables()}
    tables.pop("kpi_targets")
    functions = set(init_db.REQUIRED_RPCS) | set(init_db._expected_rpcs())

    with patch("db.init_db._direct_dsn", return_value=""), \
         patch("db.init_db._postgrest_inventory", return_value=(tables, functions)):
        assert init_db.verify() is False

    output = capsys.readouterr().out
    assert "[MISSING] kpi_targets" in output


def test_verify_passes_when_every_expected_object_exists(capsys):
    tables = {name: "on" for name in init_db._expected_tables()}
    functions = set(init_db.REQUIRED_RPCS) | set(init_db._expected_rpcs())

    with patch("db.init_db._direct_dsn", return_value=""), \
         patch("db.init_db._postgrest_inventory", return_value=(tables, functions)):
        assert init_db.verify() is True

    assert "RESULT: PASS" in capsys.readouterr().out
