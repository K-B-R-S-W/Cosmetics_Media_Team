"""The pre-SIGKILL cleanup: close the run AND its queue row, best effort.

On Fly the worker Machine's restart policy is "no", so nothing restarts the process
after a hard deadline. Without this cleanup the run row stayed "running" until the
age-based reaper (hard deadline + 300 s), which is why the banner sat at "Saving 90%"
for minutes after the incident. These tests pin:

  * the callback closes BOTH rows by compare-and-set;
  * it runs BEFORE the kill, on a short budget;
  * a hung or failing cleanup never blocks the kill;
  * a scan that already finished is never overwritten.
"""
from __future__ import annotations

import os
import signal
import threading
import time

from trends import repository
from worker.hard_deadline import CLEANUP_BUDGET_SEC, HardDeadline
from worker.runner import _trends_hard_kill_cleanup


# --------------------------------------------------------------------------- #
# The cleanup callback itself                                                 #
# --------------------------------------------------------------------------- #
class _Query:
    def __init__(self, db, table):
        self.db = db
        self.table = table
        self.op = "select"
        self.payload = None
        self.filters = []

    def select(self, *a, **k):
        return self

    def update(self, payload):
        self.op = "update"
        self.payload = payload
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def in_(self, column, values):
        self.filters.append((column, list(values)))
        return self

    def limit(self, value):
        return self

    def order(self, *a, **k):
        return self

    def execute(self):
        rows = self.db.tables.setdefault(self.table, [])
        matched = list(rows)
        for column, value in self.filters:
            matched = [row for row in matched if row.get(column) == value]
        if self.op == "update":
            for row in matched:
                row.update(self.payload)
            return type("R", (), {"data": matched})()
        return type("R", (), {"data": matched})()


class _Db:
    def __init__(self):
        self.tables = {"trend_runs": [], "scraper_runs": []}

    def table(self, name):
        return _Query(self, name)


def test_the_cleanup_closes_the_run_and_its_queue_row():
    db = _Db()
    db.tables["trend_runs"].append({"id": "run-1", "status": "running"})
    db.tables["scraper_runs"].append(
        {"id": "job-1", "run_type": "trends_scan", "status": "running", "error_msg": None}
    )

    _trends_hard_kill_cleanup(db, "run-1", "job-1")()

    run = db.tables["trend_runs"][0]
    job = db.tables["scraper_runs"][0]
    assert run["status"] == "failed"
    assert "timed out while saving" in (run["error_msg"] or "").lower()
    assert run["finished_at"]
    # The queue row is closed too, so the banner clears and the next claim ignores it.
    assert job["status"] == "error"
    assert "timed out while saving" in (job["error_msg"] or "").lower()


def test_a_scan_that_already_finished_is_never_overwritten():
    """The compare-and-set is the whole safety property."""
    db = _Db()
    db.tables["trend_runs"].append({"id": "run-1", "status": "succeeded", "error_msg": None})
    db.tables["scraper_runs"].append(
        {"id": "job-1", "run_type": "trends_scan", "status": "success", "error_msg": None}
    )

    _trends_hard_kill_cleanup(db, "run-1", "job-1")()

    assert db.tables["trend_runs"][0]["status"] == "succeeded"
    assert db.tables["trend_runs"][0].get("error_msg") is None
    assert db.tables["scraper_runs"][0]["status"] == "success"


def test_the_cleanup_never_raises_when_the_database_is_down():
    class Boom:
        def table(self, name):
            raise RuntimeError("db unreachable")

    # Must not raise: the deadline still has to end the process.
    _trends_hard_kill_cleanup(Boom(), "run-1", "job-1")()


def test_a_missing_run_id_is_tolerated():
    db = _Db()
    # No rows at all: the CAS simply matches nothing.
    _trends_hard_kill_cleanup(db, None, None)()


def test_repository_close_run_and_job_reports_what_it_closed():
    db = _Db()
    db.tables["trend_runs"].append({"id": "run-1", "status": "running"})
    db.tables["scraper_runs"].append({"id": "job-1", "run_type": "trends_scan", "status": "running"})

    result = repository.close_run_and_job(db, "run-1", "job-1", "Scan timed out while saving")
    assert result == {"run_closed": True, "job_closed": True}

    # A second call changes nothing, because the rows are already closed.
    again = repository.close_run_and_job(db, "run-1", "job-1", "x")
    assert again == {"run_closed": False, "job_closed": False}


# --------------------------------------------------------------------------- #
# HardDeadline: ordering, budget, and never blocking the kill                #
# --------------------------------------------------------------------------- #
def test_cleanup_runs_before_the_process_is_killed(monkeypatch):
    order: list[str] = []

    deadline = HardDeadline(1800, label="trends trends_scan x", on_timeout=lambda: order.append("cleanup"))
    monkeypatch.setattr(deadline, "_flush_logs", lambda: order.append("flush"))
    killed = {"yes": False}

    def fake_kill(*_a):
        order.append("kill")
        killed["yes"] = True

    import os

    monkeypatch.setattr(os, "kill", fake_kill)

    monkeypatch.setattr(signal, "SIGKILL", 9, raising=False)

    deadline._terminate()

    assert killed["yes"] is True
    assert order.index("cleanup") < order.index("kill"), "cleanup must precede the kill"
    assert order.index("flush") < order.index("kill")


def test_a_failing_cleanup_still_kills_the_process(monkeypatch):

    killed = {"yes": False}
    monkeypatch.setattr(os, "kill", lambda *a: killed.__setitem__("yes", True))
    monkeypatch.setattr(signal, "SIGKILL", 9, raising=False)

    def boom():
        raise RuntimeError("cleanup exploded")

    HardDeadline(1800, label="x", on_timeout=boom)._terminate()
    assert killed["yes"] is True


def test_a_hung_cleanup_is_abandoned_after_the_short_budget(monkeypatch):
    """A hung DB call must cost ~3 s, not the whole kill."""

    killed = {"yes": False}
    monkeypatch.setattr(os, "kill", lambda *a: killed.__setitem__("yes", True))
    monkeypatch.setattr(signal, "SIGKILL", 9, raising=False)

    release = threading.Event()

    def hang():
        release.wait(10)

    started = time.monotonic()
    try:
        HardDeadline(1800, label="x", on_timeout=hang, cleanup_budget_sec=0.2)._terminate()
    finally:
        release.set()
    elapsed = time.monotonic() - started

    assert killed["yes"] is True
    assert elapsed < 2.0, f"the cleanup budget must cap the wait, took {elapsed:.2f}s"
    assert CLEANUP_BUDGET_SEC <= 5


def test_no_callback_means_no_extra_work(monkeypatch):

    killed = {"yes": False}
    monkeypatch.setattr(os, "kill", lambda *a: killed.__setitem__("yes", True))
    monkeypatch.setattr(signal, "SIGKILL", 9, raising=False)

    HardDeadline(1800, label="x")._terminate()
    assert killed["yes"] is True


def test_the_docstring_no_longer_claims_systemd_restarts_the_worker():
    """The stale recovery claim cost real debugging time; it must not come back.

    Fly runs the worker Machine with restart policy "no", so nothing restarts it after
    a SIGKILL. Recovery is: a queued row wakes the Machine, whose startup recovery
    closes the killed run.
    """
    import worker.hard_deadline as module

    doc = module.__doc__ or ""
    assert "systemd" in doc, "the docstring must explain WHY the old claim was wrong"
    assert "restart policy" in doc.lower() or "policy" in doc.lower()
    assert "startup recovery" in doc.lower()
