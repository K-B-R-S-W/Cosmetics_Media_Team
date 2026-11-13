"""C3 — the heartbeat must carry state written by the MAIN loop, not the thread."""
from __future__ import annotations

from types import SimpleNamespace

import worker.runner as runner


def make_service():
    service = runner.WorkerService.__new__(runner.WorkerService)
    service.system_status = "SYSTEM ONLINE"
    service.worker_state = "systemd active"
    service.model_state = "Active"
    service.status_code = "200 OK"
    service.last_error = None
    service.claim_manager = SimpleNamespace(worker_id="worker-1")
    service.last_poll_at = None
    service.last_job_finished_at = None
    service.last_job_status = None
    service.consecutive_degraded_or_failed_jobs = 0
    service.host = "host-a"
    service.worker_kind = "local"
    service._ping_heartbeat = lambda: None
    return service


def test_heartbeat_payload_reports_poll_time_set_by_the_main_loop(monkeypatch):
    service = make_service()
    assert service._heartbeat_payload()["last_poll_at"] is None, (
        "the heartbeat thread must not invent a poll time"
    )

    monkeypatch.setattr(runner.time, "time", lambda: 1234.5)
    service._mark_poll()
    payload = service._heartbeat_payload()
    assert payload["last_poll_at"] == 1234.5
    assert payload["host"] == "host-a"
    assert payload["worker_kind"] == "local"

    # Sending more heartbeats never moves the poll marker.
    service._heartbeat_payload()
    payload = service._heartbeat_payload()
    assert payload["last_poll_at"] == 1234.5


def test_job_outcomes_drive_the_streak_and_last_status(monkeypatch):
    service = make_service()
    monkeypatch.setattr(runner.time, "time", lambda: 2000.0)

    service._record_job_outcome("completed")
    assert service.last_job_status == "completed"
    assert service.consecutive_degraded_or_failed_jobs == 0

    service._record_job_outcome("degraded")
    service._record_job_outcome("failed")
    service._record_job_outcome("degraded")
    assert service.last_job_status == "degraded"
    assert service.consecutive_degraded_or_failed_jobs == 3
    assert service.last_job_finished_at == 2000.0
    payload = service._heartbeat_payload()
    assert payload["last_job_status"] == "degraded"
    assert payload["consecutive_degraded_or_failed_jobs"] == 3
    assert payload["last_job_finished_at"] == 2000.0

    # A cancellation is not a failure and must not reset or grow the streak.
    service._record_job_outcome("cancelled")
    assert service.consecutive_degraded_or_failed_jobs == 3

    service._record_job_outcome("completed")
    assert service.consecutive_degraded_or_failed_jobs == 0


def test_worker_kind_comes_from_the_environment(monkeypatch):
    monkeypatch.delenv("WORKER_KIND", raising=False)
    monkeypatch.delenv("FLY_APP_NAME", raising=False)
    monkeypatch.delenv("FLY_MACHINE_ID", raising=False)
    monkeypatch.delenv("FLY_ALLOC_ID", raising=False)
    assert runner.worker_kind_from_env() == "local"

    monkeypatch.setenv("FLY_APP_NAME", "media-worker")
    assert runner.worker_kind_from_env() == "fly"

    monkeypatch.setenv("WORKER_KIND", "local")
    assert runner.worker_kind_from_env() == "local"
