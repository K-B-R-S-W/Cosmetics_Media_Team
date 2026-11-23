"""RUN 11 / F-22: the competitor check queue is work, everywhere work is counted.

A queued/running ``competitor_check_runs`` row was invisible to both readers:

* ``deploy_gate.active_work()`` counted only analysis_jobs and scraper_runs, so
  ``drain()`` could declare the system drained while a check was still running;
* ``healthService.buildQueue`` counted the same two, so the badge said "nothing
  queued" with a check waiting.

The worker itself already records ``active_work.kind = "competitor_check"`` on the
heartbeat, so this brings the two readers in line with what the worker says.
"""

from __future__ import annotations

from unittest.mock import MagicMock, patch

from worker.deploy_gate import active_work, active_count, drain


def _fake_db(rows_by_table: dict[str, list[dict]] | None = None):
    """A Supabase stand-in that answers each table with its own rows."""
    rows = rows_by_table or {}
    db = MagicMock()

    def table(name):
        chain = MagicMock()
        # every filter/ordering call returns the same chain
        for method in ("select", "or_", "in_", "eq", "order", "limit"):
            getattr(chain, method).return_value = chain
        chain.execute.return_value = MagicMock(data=rows.get(name, []))
        return chain

    db.table.side_effect = table
    return db


def test_active_work_includes_a_running_competitor_check():
    db = _fake_db({
        "analysis_jobs": [],
        "scraper_runs": [],
        "competitor_check_runs": [{"id": "check-1", "started_at": "2026-11-23T00:00:00Z",
                                   "status": "running"}],
    })
    with patch("worker.deploy_gate.get_db", return_value=db):
        work = active_work()

    assert [row["id"] for row in work["checks"]] == ["check-1"]


def test_active_work_includes_a_queued_competitor_check():
    db = _fake_db({
        "competitor_check_runs": [{"id": "check-2", "started_at": None, "status": "queued"}],
    })
    with patch("worker.deploy_gate.get_db", return_value=db):
        work = active_work()

    assert [row["id"] for row in work["checks"]] == ["check-2"]


def test_active_count_counts_the_check_queue():
    db = _fake_db({
        "analysis_jobs": [{"id": "job-1"}],
        "scraper_runs": [],
        "competitor_check_runs": [{"id": "check-1"}],
    })
    with patch("worker.deploy_gate.get_db", return_value=db):
        assert active_count() == 2


def test_drain_waits_for_a_running_check_before_reporting_drained():
    """The regression: drain must not return while a check is still in flight."""
    db = _fake_db({
        "analysis_jobs": [],
        "scraper_runs": [],
        "competitor_check_runs": [],
    })

    observations = {"count": 0}

    def work_reader():
        observations["count"] += 1
        # first two polls: a check is still running; then it finishes
        if observations["count"] <= 2:
            return {"analyses": [], "scrapers": [],
                    "checks": [{"id": "check-1", "status": "running"}]}
        return active_work()

    with patch("worker.deploy_gate.get_db", return_value=db):
        result = drain(
            30,
            1,
            pause_reader=lambda: True,
            work_reader=work_reader,
            sleep=lambda _: None,
            monotonic=lambda: 0,
        )

    assert observations["count"] > 2, "drain must have polled past the running check"
    assert result["checks"] == []


def test_drain_sees_a_check_row_through_the_real_reader():
    """End-to-end through active_work(): a live check keeps drain from finishing."""
    db = _fake_db({
        "analysis_jobs": [],
        "scraper_runs": [],
        "competitor_check_runs": [{"id": "check-live", "started_at": None, "status": "running"}],
    })
    with patch("worker.deploy_gate.get_db", return_value=db):
        work = active_work()
    assert work["checks"], "the real reader must see the check row"
    # drain's emptiness test is over the three lists, so a non-empty checks list is
    # enough to keep it waiting (pinned by the test above).
