from __future__ import annotations

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from competitors import check_run


class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeTable:
    def __init__(self, db, name):
        self._db = db
        self._name = name
        self._op = "select"
        self._payload = None
        self._filters = {}
        self._limit = None

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, key, value):
        self._filters[key] = value
        return self

    def order(self, *_args, **_kwargs):
        return self

    def limit(self, n):
        self._limit = n
        return self

    def update(self, payload):
        self._op = "update"
        self._payload = dict(payload)
        return self

    def insert(self, payload):
        self._op = "insert"
        self._payload = dict(payload)
        return self

    def execute(self):
        rows = self._db.tables.setdefault(self._name, [])
        if self._op == "insert":
            row = {"id": f"{self._name}-{len(rows) + 1}", **self._payload}
            rows.append(row)
            return _FakeResult([row])

        matched = [
            row for row in rows
            if all(row.get(k) == v for k, v in self._filters.items())
        ]
        if self._op == "update":
            if (
                self._name == "competitor_check_runs"
                and self._db.reject_cancelled_status
                and self._payload.get("status") == "cancelled"
            ):
                raise RuntimeError("competitor_check_runs_status_check violated")
            for row in matched:
                row.update(self._payload)
            return _FakeResult(matched)

        if self._name == "competitor_check_runs" and self._db.missing_cancel_column:
            raise RuntimeError("column cancel_requested does not exist")
        if self._limit is not None:
            matched = matched[: self._limit]
        return _FakeResult(matched)


class _FakeDb:
    def __init__(self, tables=None, *, reject_cancelled_status=False, missing_cancel_column=False):
        self.tables = tables or {}
        self.reject_cancelled_status = reject_cancelled_status
        self.missing_cancel_column = missing_cancel_column

    def table(self, name):
        return _FakeTable(self, name)


def test_check_cancelled_reads_flag_and_handles_missing_column():
    db = _FakeDb({
        "competitor_check_runs": [
            {"id": "r1", "status": "running", "cancel_requested": False},
            {"id": "r2", "status": "running", "cancel_requested": True},
            {"id": "r3", "status": "cancelled", "cancel_requested": False},
        ]
    })
    assert check_run._check_cancelled(db, "r1") is False
    assert check_run._check_cancelled(db, "r2") is True
    assert check_run._check_cancelled(db, "r3") is True
    assert check_run._check_cancelled(db, "missing") is False

    old_db = _FakeDb(
        {"competitor_check_runs": [{"id": "r1", "status": "running"}]},
        missing_cancel_column=True,
    )
    assert check_run._check_cancelled(old_db, "r1") is False


def test_capture_brands_stops_starting_new_brands_and_keeps_finished_results(monkeypatch):
    started = []
    cancelled_flag = {"value": False}

    def fake_capture(competitor_id, **_kwargs):
        started.append(competitor_id)
        cancelled_flag["value"] = True
        return SimpleNamespace(
            to_dict=lambda: {
                "capture_id": f"cap-{competitor_id}",
                "competitor_name": f"Brand {competitor_id}",
                "ads_kept": 2,
                "ads_dropped": 0,
                "snapshots": 3,
                "ads": [{"cost_usd": 0.01}],
                "profiles": [],
                "errors": [],
            }
        )

    monkeypatch.setattr(check_run, "capture_competitor", fake_capture)
    monkeypatch.setattr(check_run, "MAX_PARALLEL_CAPTURES", 1)

    brands = [{"competitor_id": f"c{i}", "name": f"Brand c{i}"} for i in range(5)]
    results = check_run.capture_brands(
        _FakeDb(),
        brands,
        cancel_check=lambda: cancelled_flag["value"],
    )
    assert len(started) == 1
    assert len(results) == 1
    assert results[0]["ads_kept"] == 2
    assert results[0]["cost_usd"] == 0.01


def test_run_check_on_cancel_skips_tiktok_google_report_and_writes_cancelled(monkeypatch):
    db = _FakeDb({
        "competitor_check_runs": [
            {
                "id": "run-1",
                "status": "queued",
                "competitor_ids": ["c1", "c2"],
                "ads_per_competitor": 2,
                "cancel_requested": False,
            }
        ],
        "competitors": [
            {"id": "c1", "name": "Alpha", "platform": "facebook"},
            {"id": "c2", "name": "Beta", "platform": "facebook"},
        ],
        "competitor_reports": [],
    })

    def fake_capture_brands(_db, _brands, **_kwargs):
        db.tables["competitor_check_runs"][0]["cancel_requested"] = True
        return [
            {
                "competitor_id": "c1",
                "name": "Alpha",
                "ads_kept": 3,
                "snapshots": 5,
                "cost_usd": 0.025,
                "errors": [],
            }
        ]

    tiktok_called = {"called": False}
    google_called = {"called": False}
    monkeypatch.setattr(check_run, "capture_brands", fake_capture_brands)
    monkeypatch.setattr(
        check_run,
        "run_tiktok_ads_step",
        lambda *_a, **_kw: tiktok_called.update(called=True),
    )
    monkeypatch.setattr(
        check_run,
        "run_google_ads_step",
        lambda *_a, **_kw: google_called.update(called=True),
    )

    out = check_run.run_check(db, "run-1", allow_ai=False)
    row = db.tables["competitor_check_runs"][0]
    assert out["status"] == "cancelled"
    assert out["report_id"] is None
    assert row["status"] == "cancelled"
    assert row["error_message"] == "Stopped by the user"
    assert row["cost_usd"] == 0.025
    assert len(row["per_competitor_results"]) == 1
    assert tiktok_called["called"] is False
    assert google_called["called"] is False
    assert db.tables["competitor_reports"] == []


def test_run_check_cancelled_falls_back_to_failed_when_check_constraint_rejects_cancelled(monkeypatch):
    db = _FakeDb(
        {
            "competitor_check_runs": [
                {
                    "id": "run-2",
                    "status": "queued",
                    "competitor_ids": ["c1"],
                    "ads_per_competitor": 2,
                    "cancel_requested": False,
                }
            ],
            "competitors": [{"id": "c1", "name": "Alpha", "platform": "facebook"}],
            "competitor_reports": [],
        },
        reject_cancelled_status=True,
    )

    def fake_capture_brands(_db, _brands, **_kwargs):
        db.tables["competitor_check_runs"][0]["cancel_requested"] = True
        return [{"competitor_id": "c1", "name": "Alpha", "ads_kept": 1, "cost_usd": 0.01}]

    monkeypatch.setattr(check_run, "capture_brands", fake_capture_brands)
    out = check_run.run_check(db, "run-2", allow_ai=False)
    row = db.tables["competitor_check_runs"][0]
    assert out["status"] == "failed"
    assert row["status"] == "failed"
    assert row["error_message"] == "Stopped by the user"
    assert row["cost_usd"] == 0.01


def test_cooldown_and_reaper_and_queued_stop_ignore_cancelled_runs():
    now = datetime.now(timezone.utc)
    cancelled_row = {
        "id": "run-c",
        "status": "cancelled",
        "kind": "brand_check",
        "started_at": (now - timedelta(minutes=2)).isoformat(),
        "competitor_ids": ["c1"],
    }
    db = _FakeDb({"competitor_check_runs": [cancelled_row]})
    assert check_run.cooldown_block(db, ["c1"], now=now) is None
    assert check_run.is_stale_queued_run(cancelled_row, now=now + timedelta(hours=2)) is False
    assert check_run.recover_interrupted(db) == 0

    # A queued run stopped before worker claims it raises RunAlreadyClaimed.
    with pytest.raises(check_run.RunAlreadyClaimed):
        check_run.run_check(db, "run-c", allow_ai=False)
