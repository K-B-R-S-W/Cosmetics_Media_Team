"""A Trends scan that lost its worker must stop blocking the next one.

The incident: the Machine restarted mid-scan. `_reap_stale_scrapers` closed the
queue row at 09:46, but nothing closed `trend_runs`, which stayed `running` for a
day and kept "Find New Reels" disabled.

Every test here uses an in-memory two-table fake; no database, no network, no
Apify spend. The close is always a compare-and-set on `status = running`, so a
live scan can never be closed by these code paths.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from trends import repository
from trends.worker import TrendsError, run_scan_job
from worker import runner

NOW = datetime(2026, 12, 2, 10, 0, tzinfo=timezone.utc)
STOPPED = "Worker stopped before the scan finished"


class _Result:
    def __init__(self, data):
        self.data = data


class _Query:
    def __init__(self, db, table):
        self.db = db
        self.table_name = table
        self.op = "select"
        self.payload = None
        self.filters = []
        self.row_limit = None

    def select(self, *_args, **_kwargs):
        return self

    def insert(self, payload):
        self.op = "insert"
        self.payload = payload
        return self

    def update(self, payload):
        self.op = "update"
        self.payload = payload
        return self

    def eq(self, column, value):
        self.filters.append(("eq", column, value))
        return self

    def in_(self, column, values):
        self.filters.append(("in", column, list(values)))
        return self

    def is_(self, column, value):
        self.filters.append(("is", column, None if str(value) == "null" else value))
        return self

    def lt(self, column, value):
        self.filters.append(("lt", column, value))
        return self

    def order(self, *_args, **_kwargs):
        return self

    def limit(self, value):
        self.row_limit = value
        return self

    def _matches(self, row):
        for kind, column, value in self.filters:
            if kind == "eq" and row.get(column) != value:
                return False
            if kind == "in" and row.get(column) not in value:
                return False
            if kind == "is" and row.get(column) is not value:
                return False
            if kind == "lt" and not (str(row.get(column) or "") < str(value)):
                return False
        return True

    def execute(self):
        rows = self.db.tables.setdefault(self.table_name, [])
        if self.op == "insert":
            row = {"id": f"id-{len(rows) + 1}", **self.payload}
            rows.append(row)
            return _Result([row])
        matched = [row for row in rows if self._matches(row)]
        if self.op == "update":
            for row in matched:
                row.update(self.payload)
            return _Result(matched)
        if self.row_limit is not None:
            matched = matched[: self.row_limit]
        return _Result(matched)


class FakeDb:
    def __init__(self):
        self.tables = {
            "trend_seeds": [],
            "trend_runs": [],
            "trend_items": [],
            "scraper_runs": [],
        }

    def table(self, name):
        return _Query(self, name)


def _service():
    service = runner.WorkerService.__new__(runner.WorkerService)
    service.runtime_config = SimpleNamespace(scraper_hard_timeout_sec=1800)
    return service


def _running_scan(db, run_id="run-1", *, started_minutes_ago=10):
    started = NOW - timedelta(minutes=started_minutes_ago)
    db.tables["trend_runs"].append({
        "id": run_id,
        "status": "running",
        "created_at": (started - timedelta(minutes=1)).isoformat(),
        "started_at": started.isoformat(),
    })
    return db.tables["trend_runs"][-1]


def _queue_row(db, trend_run_id="run-1", *, status="running", minutes_ago=10):
    started = NOW - timedelta(minutes=minutes_ago)
    db.tables["scraper_runs"].append({
        "id": f"job-{len(db.tables['scraper_runs']) + 1}",
        "run_type": "trends_scan",
        "status": status,
        "worker_id": None,
        "started_at": started.isoformat(),
        "details": {"trend_run_id": trend_run_id},
    })
    return db.tables["scraper_runs"][-1]


# ------------------------------------------------ (a) startup recovery ---
def test_startup_recovery_fails_a_running_scan_whose_queue_row_was_closed():
    """The incident, exactly: trend run 5f0bd6de, queue row closed at 09:46.

    The queue row's error text is the one `_reap_stale_scrapers` writes when a
    Machine restart killed the worker. The run is only 2 minutes old, so the time
    rule cannot close it: the dead link is the evidence.
    """
    db = FakeDb()
    db.tables["trend_runs"].append({
        "id": "5f0bd6de-813b-481d-bb66-44880d6638b0",
        "status": "running",
        "created_at": (NOW - timedelta(minutes=3)).isoformat(),
        "started_at": (NOW - timedelta(minutes=2)).isoformat(),
    })
    db.tables["scraper_runs"].append({
        "id": "a39aa32e-0000-0000-0000-000000000000",
        "run_type": "trends_scan",
        "status": "error",
        "error_msg": "Confirmed dead or timed-out worker ownership",
        "worker_id": None,
        "started_at": (NOW - timedelta(minutes=3)).isoformat(),
        "details": {"trend_run_id": "5f0bd6de-813b-481d-bb66-44880d6638b0"},
    })

    assert _service()._recover_stale_trend_runs(db) == 1
    row = db.tables["trend_runs"][0]
    assert row["status"] == "failed"
    assert row["error_msg"] == STOPPED
    assert row["finished_at"]


# ------------------------------------------- (b) the time rule + live row ---
def test_a_running_scan_with_no_linked_queue_row_past_the_grace_is_failed():
    """Path 5: a CLI scan has no queue row at all, so only age can prove it dead."""
    db = FakeDb()
    _running_scan(db, started_minutes_ago=10)

    assert repository.reap_stale_running_runs(db, now=NOW) == 1
    row = db.tables["trend_runs"][0]
    assert row["status"] == "failed"
    assert row["error_msg"] == STOPPED


def test_the_orphan_threshold_is_hard_timeout_plus_grace():
    """The threshold follows the constants, never a copied literal."""
    from trends import constants

    assert repository.RUNNING_SCAN_DEAD_AFTER_SEC == 540
    assert repository.RUNNING_SCAN_DEAD_AFTER_SEC == (
        constants.SCAN_HARD_TIMEOUT_SEC + constants.STALE_RUNNING_SCAN_GRACE_SEC
    )


def test_a_running_scan_inside_the_hard_timeout_is_left_alone():
    """A 240 s scan cannot be declared dead after 2 minutes."""
    db = FakeDb()
    _running_scan(db, started_minutes_ago=2)

    assert repository.reap_stale_running_runs(db, now=NOW) == 0
    assert db.tables["trend_runs"][0]["status"] == "running"


def test_a_linked_running_job_past_the_hard_timeout_closes_both_rows():
    """A Trends job is hard-killed at 240 s, so a 10-minute 'running' link is dead.

    If the Machine is stopped, Find New Reels is what wakes the worker, so a
    stale-but-"live" link must not keep it disabled for the 45-minute scraper rule.
    """
    db = FakeDb()
    _running_scan(db, started_minutes_ago=10)
    _queue_row(db, status="running", minutes_ago=10)

    assert repository.reap_stale_running_runs(db, now=NOW) == 1
    assert db.tables["trend_runs"][0]["status"] == "failed"
    assert db.tables["trend_runs"][0]["error_msg"] == STOPPED
    job = db.tables["scraper_runs"][0]
    assert job["status"] == "error"
    assert job["error_msg"] == STOPPED
    assert job["finished_at"]


def test_a_linked_running_job_inside_the_hard_timeout_is_left_alone():
    db = FakeDb()
    _running_scan(db, started_minutes_ago=2)
    _queue_row(db, status="running", minutes_ago=2)

    assert repository.reap_stale_running_runs(db, now=NOW) == 0
    assert db.tables["trend_runs"][0]["status"] == "running"
    assert db.tables["scraper_runs"][0]["status"] == "running"


def test_a_linked_queued_job_is_never_closed_by_the_running_rule():
    """The 15-minute queued rule owns a queued link, whatever the run's age."""
    db = FakeDb()
    _running_scan(db, started_minutes_ago=120)
    _queue_row(db, status="queued", minutes_ago=120)

    assert repository.reap_stale_running_runs(db, now=NOW) == 0
    assert db.tables["trend_runs"][0]["status"] == "running"
    assert db.tables["scraper_runs"][0]["status"] == "queued"


def test_only_the_orphan_is_closed_when_a_live_scan_exists():
    """The compare-and-set is per row; a live scan in the same table is untouched."""
    db = FakeDb()
    _running_scan(db, "orphan", started_minutes_ago=10)
    _running_scan(db, "live", started_minutes_ago=2)
    _queue_row(db, "live", status="running", minutes_ago=2)

    assert repository.reap_stale_running_runs(db, now=NOW) == 1
    rows = {row["id"]: row for row in db.tables["trend_runs"]}
    assert rows["orphan"]["status"] == "failed"
    assert rows["live"]["status"] == "running"


# ------------------------------- (c) the scraper reaper closes both rows ---
def test_the_scraper_reaper_closes_the_linked_trend_run_in_the_same_pass():
    db = FakeDb()
    _running_scan(db, "run-1", started_minutes_ago=120)
    _queue_row(db, "run-1", status="queued", minutes_ago=120)

    _service()._reap_stale_scrapers(db)

    assert db.tables["scraper_runs"][0]["status"] == "error"
    row = db.tables["trend_runs"][0]
    assert row["status"] == "failed"
    assert row["error_msg"] == STOPPED


def test_the_scraper_reaper_leaves_a_completed_trend_run_alone():
    db = FakeDb()
    row = _running_scan(db, "run-1", started_minutes_ago=120)
    row["status"] = "succeeded"
    _queue_row(db, "run-1", status="queued", minutes_ago=120)

    _service()._reap_stale_scrapers(db)

    assert db.tables["trend_runs"][0]["status"] == "succeeded"


def test_the_45_minute_scraper_rule_is_unchanged_for_non_trends_runs(monkeypatch):
    db = FakeDb()
    db.tables["scraper_runs"].append({
        "id": "competitor-1",
        "run_type": "competitor_posts",
        "status": "queued",
        "worker_id": None,
        "started_at": (NOW - timedelta(minutes=10)).isoformat(),
        "details": {},
    })
    db.tables["scraper_runs"].append({
        "id": "competitor-2",
        "run_type": "competitor_posts",
        "status": "queued",
        "worker_id": None,
        "started_at": (NOW - timedelta(minutes=60)).isoformat(),
        "details": {},
    })

    class _FixedDatetime:
        @staticmethod
        def now(tz=None):
            return NOW

    monkeypatch.setattr(runner, "datetime", _FixedDatetime)
    _service()._reap_stale_scrapers(db)

    rows = {row["id"]: row for row in db.tables["scraper_runs"]}
    assert rows["competitor-1"]["status"] == "queued", "10 minutes is inside the rule"
    assert rows["competitor-2"]["status"] == "error", "60 minutes is past the rule"
    assert db.tables["trend_runs"] == []


# ------------------------------------------------- (f) TrendsError after claim ---
def test_a_trends_error_after_the_claim_does_not_leave_the_row_running():
    db = FakeDb()
    db.tables["trend_seeds"].append(
        {"id": 1, "term": "skincare meme", "kind": "search", "is_active": True}
    )
    db.tables["trend_runs"].append({
        "id": "web-1",
        "status": "queued",
        "created_at": NOW.isoformat(),
    })

    def caller(_payload, _meta):
        raise TrendsError("The actor refused the run.")

    with pytest.raises(TrendsError):
        run_scan_job(
            db,
            trend_run_id="web-1",
            cost_per_result_usd=0.0,
            caller=caller,
            now=NOW,
        )

    row = db.tables["trend_runs"][0]
    assert row["status"] == "failed"
    assert row["error_msg"] == "The actor refused the run."
    assert row["finished_at"]
