from __future__ import annotations

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock

from config.competitor_check import CHECK_RUN_KIND, POST_REFRESH_KIND
from worker.runner import WorkerService

ALLOWED_KINDS = {CHECK_RUN_KIND, POST_REFRESH_KIND}


class Query:
    def __init__(self, rows):
        self.rows = rows
        self.filters = []
        self.or_filters = []
        self.op = None
        self.payload = None

    def select(self, *a, **k):
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def is_(self, column, value):
        self.filters.append((column, value))
        return self

    def in_(self, column, values):
        self.filters.append((column, list(values)))
        return self

    def or_(self, expression, *a, **k):
        clauses = []
        for part in str(expression).split(","):
            if part == "kind.is.null":
                clauses.append(lambda row: row.get("kind") is None)
            elif part == "kind.eq.":
                clauses.append(lambda row: row.get("kind") == "")
            elif part.startswith("kind.eq."):
                value = part[len("kind.eq."):]
                clauses.append(lambda row, v=value: row.get("kind") == v)
        self.or_filters.append(clauses)
        return self

    def order(self, *a, **k):
        return self

    def limit(self, *a, **k):
        return self

    def update(self, payload):
        if "kind" in payload and payload["kind"] not in ALLOWED_KINDS:
            raise ValueError("competitor_check_runs_kind_check")
        self.op, self.payload = "update", payload
        return self

    def execute(self):
        rows = list(self.rows)
        for column, value in self.filters:
            if isinstance(value, list):
                rows = [row for row in rows if row.get(column) in value]
            else:
                rows = [row for row in rows if row.get(column) == value]
        for clauses in self.or_filters:
            rows = [row for row in rows if any(clause(row) for clause in clauses)]
        if self.op == "update":
            for row in rows:
                row.update(self.payload)
        return SimpleNamespace(data=rows)


class Db:
    def __init__(self, tables):
        self.tables = tables

    def table(self, name):
        return Query(self.tables.setdefault(name, []))


def _service():
    service = WorkerService.__new__(WorkerService)
    service.runtime_config = SimpleNamespace(competitor_check_hard_timeout_sec=3600)
    service.active_work = None
    service.running = True
    service.heartbeat_monitor = MagicMock()
    service._ping_heartbeat = MagicMock()
    service._exit_now = MagicMock()
    return service


def test_runner_processes_a_queued_check_once_and_skips_post_refresh(monkeypatch):
    from competitors import check_run as cr
    from db import client as db_client

    service = _service()
    rows = [
        {"id": "refresh-1", "status": "queued", "kind": POST_REFRESH_KIND, "started_at": "1"},
        {"id": "check-1", "status": "queued", "kind": CHECK_RUN_KIND, "started_at": "2"},
    ]
    db = Db({"competitor_check_runs": rows})
    calls = []

    def fake_run_check(db_arg, run_id, allow_ai=True):
        calls.append((run_id, allow_ai, service.active_work.copy()))
        next(row for row in rows if row["id"] == run_id)["status"] = "completed"
        return {"run_id": run_id}

    monkeypatch.setattr(cr, "run_check", fake_run_check)
    service._retry_db = lambda operation: operation(db)
    monkeypatch.setattr(db_client, "get_db", lambda: db)

    assert service._process_pending_check_runs(db) is True
    assert service._process_pending_check_runs(db) is False
    assert calls == [("check-1", True, {"kind": "competitor_check", "id": "check-1",
                                        "started_at": calls[0][2]["started_at"],
                                        "hard_timeout_sec": 3600})]
    assert service.active_work is None


def test_idle_exit_keeps_the_worker_alive_for_queued_and_running_checks():
    service = _service()
    now = datetime.now(timezone.utc)
    fresh = (now - timedelta(minutes=3)).isoformat()
    stale = (now - timedelta(minutes=30)).isoformat()
    queued = Db({"analysis_jobs": [], "scraper_runs": [],
                 "competitor_check_runs": [{"id": "c1", "status": "queued",
                                            "kind": CHECK_RUN_KIND, "started_at": fresh}]})
    running = Db({"analysis_jobs": [], "scraper_runs": [],
                  "competitor_check_runs": [{"id": "c2", "status": "running",
                                             "kind": CHECK_RUN_KIND, "started_at": stale}]})
    post_refresh_only = Db({"analysis_jobs": [], "scraper_runs": [],
                            "competitor_check_runs": [{"id": "r1", "status": "queued",
                                                       "kind": POST_REFRESH_KIND,
                                                       "started_at": fresh}]})
    stale_only = Db({"analysis_jobs": [], "scraper_runs": [],
                     "competitor_check_runs": [{"id": "c3", "status": "queued",
                                                "kind": CHECK_RUN_KIND, "started_at": stale}]})
    assert service._queues_have_work(queued) is True
    assert service._queues_have_work(running) is True
    assert service._queues_have_work(post_refresh_only) is False
    assert service._queues_have_work(stale_only) is False


def test_stale_queued_checks_are_expired_and_never_run(monkeypatch):
    from competitors import check_run as cr
    from db import client as db_client

    service = _service()
    now = datetime.now(timezone.utc)
    rows = [
        {"id": "stale-1", "status": "queued", "kind": CHECK_RUN_KIND,
         "started_at": (now - timedelta(minutes=30)).isoformat()},
        {"id": "fresh-1", "status": "queued", "kind": CHECK_RUN_KIND,
         "started_at": (now - timedelta(minutes=3)).isoformat()},
        {"id": "refresh-1", "status": "queued", "kind": POST_REFRESH_KIND,
         "started_at": (now - timedelta(minutes=30)).isoformat()},
    ]
    db = Db({"competitor_check_runs": rows})
    calls = []

    def fake_run_check(db_arg, run_id, allow_ai=True):
        calls.append(run_id)
        next(row for row in rows if row["id"] == run_id)["status"] = "completed"

    monkeypatch.setattr(cr, "run_check", fake_run_check)
    service._retry_db = lambda operation: operation(db)
    monkeypatch.setattr(db_client, "get_db", lambda: db)

    assert service._process_pending_check_runs(db) is True
    assert calls == ["fresh-1"]
    by_id = {row["id"]: row for row in rows}
    assert by_id["stale-1"]["status"] == "failed"
    assert by_id["stale-1"]["error_message"] == "expired before the worker could run it"
    assert by_id["refresh-1"]["status"] == "queued"



def test_sigterm_marks_the_active_check_interrupted_and_exits_promptly(monkeypatch):
    from competitors import check_run as cr
    from db import client as db_client

    service = _service()
    service.active_work = {"kind": "competitor_check", "id": "check-1"}
    service.system_status = ""
    service.worker_state = ""
    service.model_state = ""
    service.status_code = ""
    service.last_error = ""
    marked = []
    monkeypatch.setattr(db_client, "get_db", lambda: object())
    monkeypatch.setattr(cr, "mark_interrupted", lambda db, run_id: marked.append(run_id))

    service._handle_shutdown(15, None)

    assert marked == ["check-1"]
    service._exit_now.assert_called_once_with(143)
    service.heartbeat_monitor.stop.assert_called_once()


def test_sigterm_keeps_the_existing_scraper_behaviour(monkeypatch):
    from competitors import check_run as cr

    service = _service()
    service.active_work = {"kind": "scraper", "id": "scraper-1"}
    service.system_status = ""
    service.worker_state = ""
    service.model_state = ""
    service.status_code = ""
    service.last_error = ""
    called = []
    monkeypatch.setattr(cr, "mark_interrupted", lambda *a: called.append(a))

    service._handle_shutdown(15, None)

    assert called == []
    service._exit_now.assert_not_called()
    service.heartbeat_monitor.stop.assert_called_once()
