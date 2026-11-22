"""RUN 2 / W2: a running job refreshes analysis_jobs.heartbeat_at every 60 s.

Before this, ``ClaimManager.heartbeat`` had no caller, so a silent stage (OCR,
vision) wrote nothing between ``report_progress`` calls and its row could look
stale to the reclaimer. The refresh rides the existing 60 s heartbeat thread: no
new timer, one single-row UPDATE per running job per minute.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock

import worker.runner as runner


def _service(active_job_id, heartbeat):
    service = runner.WorkerService.__new__(runner.WorkerService)
    service.system_status = "SYSTEM ONLINE"
    service.worker_state = "systemd active"
    service.model_state = "Active"
    service.status_code = "200 OK"
    service.last_error = None
    service.claim_manager = SimpleNamespace(worker_id="worker-1", heartbeat=heartbeat)
    service.last_poll_at = None
    service.last_job_finished_at = None
    service.last_job_status = None
    service.consecutive_degraded_or_failed_jobs = 0
    service.active_work = None
    service.job_hard_timeout_sec = 1800
    service.host = "host-a"
    service.worker_kind = "local"
    service.active_job_id = active_job_id
    return service


def test_job_heartbeat_fires_for_the_running_job_only():
    calls = []
    service = _service("job-42", lambda job_id: calls.append(job_id))

    service._ping_job_heartbeat()
    assert calls == ["job-42"]

    service.active_job_id = None
    service._ping_job_heartbeat()
    assert calls == ["job-42"], "no job, no write"


def test_job_heartbeat_failure_never_raises():
    def boom(_job_id):
        raise RuntimeError("db down")

    service = _service("job-7", boom)
    # Must be swallowed: a heartbeat can never disturb a running job.
    service._ping_job_heartbeat()


def test_ping_heartbeat_calls_the_job_heartbeat_once(monkeypatch):
    seen = []
    service = _service("job-9", lambda job_id: seen.append(job_id))

    # Isolate the local-file and Supabase writes.
    service.heartbeat_file = SimpleNamespace(
        with_suffix=lambda _s: SimpleNamespace(
            replace=lambda _p: None,
        )
    )
    service._heartbeat_payload = lambda: {"worker_id": "worker-1"}
    monkeypatch.setattr(runner.os, "open", lambda *a, **k: MagicMock(), raising=False)

    fake_db = MagicMock()
    fake_db.table.return_value.upsert.return_value.execute.return_value = None
    monkeypatch.setattr("db.client.get_db", lambda: fake_db, raising=False)

    service._ping_heartbeat()
    assert seen == ["job-9"], "one job heartbeat per worker heartbeat"


def test_reclaim_threshold_still_requires_the_hard_timeout_plus_margin():
    from worker.runtime_config import RuntimeConfig

    config = RuntimeConfig(
        job_hard_timeout_sec=1800,
        scraper_hard_timeout_sec=3600,
        reclaim_after_sec=2100,
        reclaim_safety_margin_sec=300,
    )
    assert config.reclaim_after_sec >= config.job_hard_timeout_sec + config.reclaim_safety_margin_sec
