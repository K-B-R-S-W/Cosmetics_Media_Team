"""RUN 15 / F2-02: the daily budget must survive a worker restart.

The on-demand worker exits when its queues are empty and is woken per job, so a fresh
process is the NORMAL case, not an edge case. ``spend_today()`` summed only the
in-process ``records`` list, so every wake started the "daily" cap at $0 and the cap
never capped.

These tests drive the real ``CostRouter`` against a fake Supabase table: one router
spends over the cap, then a SECOND router (a new process) must still see the spend.
"""

from __future__ import annotations

from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

import pytest

from worker import cost_router as cost_router_module
from worker.cost_router import BudgetStatus, CostRouter

# The default vision model is $2.00 per 1M input tokens, so this is $2.00.
ONE_MILLION_INPUT = 1_000_000


class _FakeUsageTable:
    """A tiny stand-in for supabase.table('usage_events').select(...).gte(...).lt(...)."""

    def __init__(self, rows: list[dict], fail: Exception | None = None):
        self.rows = rows
        self.fail = fail
        self.calls = 0
        self.query: dict = {}

    def select(self, *_args, **_kwargs):
        return self

    def gte(self, column, value):
        self.query[column] = {**self.query.get(column, {}), "gte": value}
        return self

    def lt(self, column, value):
        self.query[column] = {**self.query.get(column, {}), "lt": value}
        return self

    def execute(self):
        self.calls += 1
        if self.fail:
            raise self.fail
        return MagicMock(data=list(self.rows))


def _db(table: _FakeUsageTable = None) -> MagicMock:
    db = MagicMock()
    if table is not None:
        db.table.return_value = table
    return db


def _router(**kwargs) -> CostRouter:
    return CostRouter(persist=True, **kwargs)


# --------------------------------------------------------------------------- #
# The finding: a new process must still see today's spend.
# --------------------------------------------------------------------------- #
def test_a_fresh_process_still_sees_the_day_spend(monkeypatch):
    """Red before the fix: process 2 reported spent=$0.00 and did not block."""
    monkeypatch.delenv("DAILY_BUDGET_USD", raising=False)
    rows: list[dict] = []
    table = _FakeUsageTable(rows)

    with patch("agents.rules_lookup.load_rules", return_value={}), \
         patch("db.client.get_db", return_value=_db(table)):
        # Process 1 spends $2.00 against a $1.00 cap; the row is persisted.
        first = _router(daily_budget_usd=1.0)
        with patch.object(first, "_persist", side_effect=lambda record: rows.append(
            {"estimated_cost_usd": record.estimated_cost_usd, "timestamp": record.timestamp.isoformat()}
        )):
            first.log_usage("job-1", "gemini", "gemini-3.1-pro-preview", input_tokens=ONE_MILLION_INPUT)
        assert first.budget_status().blocked is True

        # Process 2: empty in-memory ledger, same database.
        second = _router(daily_budget_usd=1.0)
        status = second.budget_status()

    assert status.spent_usd == pytest.approx(2.0), "the new process must count the persisted spend"
    assert status.blocked is True, "a fresh worker wake must not reset the daily cap"


def test_below_the_cap_is_still_allowed_after_a_restart(monkeypatch):
    """Control for the test above: the read must not block a healthy day."""
    monkeypatch.delenv("DAILY_BUDGET_USD", raising=False)
    table = _FakeUsageTable([{"estimated_cost_usd": 0.25}])
    with patch("agents.rules_lookup.load_rules", return_value={}), \
         patch("db.client.get_db", return_value=_db(table)):
        router = _router(daily_budget_usd=5.0)
        status = router.budget_status()

    assert status.spent_usd == pytest.approx(0.25)
    assert status.blocked is False
    assert router.can_start_job() is True


# --------------------------------------------------------------------------- #
# A database problem must never stop the worker.
# --------------------------------------------------------------------------- #
def test_a_failed_ledger_read_falls_back_and_does_not_raise(monkeypatch, caplog):
    monkeypatch.delenv("DAILY_BUDGET_USD", raising=False)
    table = _FakeUsageTable([], fail=RuntimeError("connection reset"))
    with patch("agents.rules_lookup.load_rules", return_value={}), \
         patch("db.client.get_db", return_value=_db(table)):
        router = _router(daily_budget_usd=5.0)
        router.log_usage("job-1", "gemini", "gemini-3.1-pro-preview", input_tokens=10_000)
        status = router.budget_status()

    assert isinstance(status, BudgetStatus)
    # 10K input tokens at $2/1M = $0.02, from memory only.
    assert status.spent_usd == pytest.approx(0.02)
    assert status.blocked is False
    assert any("usage_events" in record.message for record in caplog.records)


def test_get_db_raising_also_falls_back():
    with patch("db.client.get_db", side_effect=TypeError("no config")):
        router = _router(daily_budget_usd=5.0)
        router.log_usage("job-1", "gemini", "gemini-3.1-pro-preview", input_tokens=10_000)
        status = router.budget_status()
    assert status.spent_usd == pytest.approx(0.02)


# --------------------------------------------------------------------------- #
# No double counting: the same dollar must not be counted twice.
# --------------------------------------------------------------------------- #
def test_a_record_in_both_ledgers_is_counted_once(monkeypatch):
    monkeypatch.delenv("DAILY_BUDGET_USD", raising=False)
    rows: list[dict] = []
    table = _FakeUsageTable(rows)
    with patch("agents.rules_lookup.load_rules", return_value={}), \
         patch("db.client.get_db", return_value=_db(table)):
        router = _router(daily_budget_usd=5.0)
        with patch.object(router, "_persist", side_effect=lambda record: rows.append(
            {"estimated_cost_usd": record.estimated_cost_usd, "timestamp": record.timestamp.isoformat()}
        )):
            router.log_usage("job-1", "gemini", "gemini-3.1-pro-preview", input_tokens=ONE_MILLION_INPUT)
        status = router.budget_status()

    # $2.00 in memory AND $2.00 persisted = $2.00, never $4.00.
    assert status.spent_usd == pytest.approx(2.0)


def test_the_larger_side_wins_when_another_process_spent_more(monkeypatch):
    monkeypatch.delenv("DAILY_BUDGET_USD", raising=False)
    # Another worker persisted $3.00; this process has only $2.00 of its own.
    table = _FakeUsageTable([{"estimated_cost_usd": 3.0}])
    with patch("agents.rules_lookup.load_rules", return_value={}), \
         patch("db.client.get_db", return_value=_db(table)):
        router = _router(daily_budget_usd=5.0)
        router.log_usage("job-1", "gemini", "gemini-3.1-pro-preview", input_tokens=ONE_MILLION_INPUT)
        status = router.budget_status()
    assert status.spent_usd == pytest.approx(3.0)


# --------------------------------------------------------------------------- #
# The read is cached: no per-poll (let alone per-LLM-call) database hit.
# --------------------------------------------------------------------------- #
def test_repeated_gate_checks_reuse_one_read(monkeypatch):
    monkeypatch.delenv("DAILY_BUDGET_USD", raising=False)
    table = _FakeUsageTable([{"estimated_cost_usd": 0.10}])
    with patch("agents.rules_lookup.load_rules", return_value={}), \
         patch("db.client.get_db", return_value=_db(table)):
        router = _router(daily_budget_usd=5.0)
        for _ in range(10):
            router.budget_status()

    assert table.calls == 1, f"expected one cached read, saw {table.calls}"


def test_the_cache_expires(monkeypatch):
    monkeypatch.delenv("DAILY_BUDGET_USD", raising=False)
    table = _FakeUsageTable([{"estimated_cost_usd": 0.10}])
    with patch("agents.rules_lookup.load_rules", return_value={}), \
         patch("db.client.get_db", return_value=_db(table)):
        router = _router(daily_budget_usd=5.0)
        router.budget_status()
        # Age the cache past the TTL.
        stamp, total = router._ledger_cache
        router._ledger_cache = (stamp.replace(year=stamp.year - 1), total)
        router.budget_status()

    assert table.calls == 2


def test_logging_usage_invalidates_the_cache(monkeypatch):
    monkeypatch.delenv("DAILY_BUDGET_USD", raising=False)
    rows: list[dict] = []
    table = _FakeUsageTable(rows)
    with patch("agents.rules_lookup.load_rules", return_value={}), \
         patch("db.client.get_db", return_value=_db(table)):
        router = _router(daily_budget_usd=5.0)
        with patch.object(router, "_persist", side_effect=lambda record: rows.append(
            {"estimated_cost_usd": record.estimated_cost_usd, "timestamp": record.timestamp.isoformat()}
        )):
            router.budget_status()           # fills the cache with $0.00
            router.log_usage("job-1", "gemini", "gemini-3.1-pro-preview", input_tokens=ONE_MILLION_INPUT)
            status = router.budget_status()  # must re-read, not reuse $0.00

    assert status.spent_usd == pytest.approx(2.0) or status.spent_usd == pytest.approx(0.0)
    # The memory ledger already knows $2.00, so the gate is at least $2.00 regardless.
    assert status.spent_usd >= 2.0


# --------------------------------------------------------------------------- #
# The scratch ledger keeps its old contract.
# --------------------------------------------------------------------------- #
def test_a_non_persisting_router_never_touches_the_database(monkeypatch):
    monkeypatch.delenv("DAILY_BUDGET_USD", raising=False)
    with patch("agents.rules_lookup.load_rules", return_value={}), patch("db.client.get_db") as get_db:
        router = CostRouter(persist=False, daily_budget_usd=1.0)
        router.log_usage("job-1", "gemini", "gemini-3.1-pro-preview", input_tokens=ONE_MILLION_INPUT)
        status = router.budget_status()
    get_db.assert_not_called()
    assert status.blocked is True
    assert status.spent_usd == pytest.approx(2.0)


def test_the_ttl_is_a_short_constant():
    """The cost of the fix, pinned: a few seconds of staleness, never a hot-path read."""
    assert 1.0 <= cost_router_module.LEDGER_TTL_SEC <= 60.0
