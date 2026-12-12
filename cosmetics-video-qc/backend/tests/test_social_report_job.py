"""Social Report queue + runner, against a tiny in-memory database."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from export import social_report_job as job


class _Result:
    def __init__(self, data):
        self.data = data


class _Query:
    def __init__(self, db, table):
        self.db, self.table, self.op, self.payload = db, table, "select", None
        self.filters = []

    def select(self, *_a):
        return self

    def update(self, payload):
        self.op, self.payload = "update", payload
        return self

    def eq(self, col, val):
        self.filters.append((col, val))
        return self

    def order(self, *_a, **_k):
        return self

    def limit(self, *_a):
        return self

    def execute(self):
        rows = [r for r in self.db.rows[self.table] if all(r.get(c) == v for c, v in self.filters)]
        if self.op == "update":
            for r in rows:
                r.update(self.payload)
        return _Result([dict(r) for r in rows])


class FakeDb:
    def __init__(self, rows):
        self.rows = {"social_reports": rows}

    def table(self, name):
        return _Query(self, name)


def _row(status="queued", age_minutes=1, month="2026-11"):
    created = datetime.now(timezone.utc) - timedelta(minutes=age_minutes)
    return {"id": "r1", "month": month, "status": status, "created_at": created.isoformat()}


def _ok_render(report_id, data, narrative):
    return f"social-reports/{report_id}.pdf"


def test_a_queued_report_is_built_and_recorded(monkeypatch):
    db = FakeDb([_row()])
    monkeypatch.setattr(job, "build_report_data_from_db", lambda _db, month: {"month": month})
    status = job.run_report(db, "r1", narrate=lambda d: {"status": "ok", "model": "m"}, render=_ok_render)
    row = db.rows["social_reports"][0]
    assert status == "completed" and row["status"] == "completed"
    assert row["pdf_key"] == "social-reports/r1.pdf" and row["narrative_status"] == "ok"


def test_a_failure_is_recorded_and_never_raises(monkeypatch):
    db = FakeDb([_row()])

    def boom(_db, _m):
        raise RuntimeError("database down https://secret.example/x?key=abc123")

    monkeypatch.setattr(job, "build_report_data_from_db", boom)
    status = job.run_report(db, "r1", render=_ok_render, narrate=lambda d: {})
    row = db.rows["social_reports"][0]
    assert status == "failed" and row["status"] == "failed"
    assert "secret.example" not in row["error_message"] and "abc123" not in row["error_message"]


def test_missing_pdf_storage_fails_honestly(monkeypatch):
    db = FakeDb([_row()])
    monkeypatch.setattr(job, "build_report_data_from_db", lambda _db, m: {"month": m})
    status = job.run_report(db, "r1", narrate=lambda d: {}, render=lambda *_a: None)
    assert status == "failed" and "storage" in db.rows["social_reports"][0]["error_message"]


def test_a_report_already_running_is_not_claimed_twice():
    db = FakeDb([_row(status="running")])
    assert job.run_report(db, "r1") == "skipped"


def test_stale_queued_reports_are_expired_not_run():
    db = FakeDb([_row(age_minutes=job.STALE_QUEUED_MINUTES + 5)])
    assert job.process_next(db) is False
    assert db.rows["social_reports"][0]["status"] == "failed"
    assert job.has_pending(db) is False


def test_interrupted_running_reports_are_failed_on_start():
    db = FakeDb([_row(status="running")])
    assert job.recover_interrupted(db) == 1
    assert db.rows["social_reports"][0]["error_message"] == "interrupted"


def test_a_bad_month_on_the_row_fails_cleanly():
    db = FakeDb([_row(month="2026-99")])
    assert job.run_report(db, "r1", narrate=lambda d: {}, render=_ok_render) == "failed"
