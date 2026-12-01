"""The inline Product Intel job must not make the shared worker look dead.

The store runs inside the poll loop, so `last_poll_at` stops moving while the
job is in flight. The heartbeat thread keeps writing fresh heartbeats during
that time, and the final one after the job used to arrive BEFORE the loop had
marked a new poll: a fresh heartbeat with a minutes-old last_poll_at is exactly
the "poll_loop_stalled" state the sidebar showed right after a good scan.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from product_intel import worker as product_intel_worker
from tests.product_intel_fake_db import FakeDb
from worker import runner


@pytest.fixture(autouse=True)
def _clear_product_intel_shutdown():
    product_intel_worker.SHUTDOWN.clear()
    yield
    product_intel_worker.SHUTDOWN.clear()


def _service() -> runner.WorkerService:
    service = runner.WorkerService.__new__(runner.WorkerService)
    service.running = True
    service.active_job_id = None
    service.active_product_intel_job_id = None
    service.active_work = None
    service.claim_manager = SimpleNamespace(worker_id="shared-worker-1")
    service.heartbeat_monitor = SimpleNamespace(start=lambda: None, stop=lambda: None)
    service.system_status = "SYSTEM ONLINE"
    service.worker_state = "systemd active"
    service.model_state = "Active"
    service.status_code = "200 OK"
    service.last_error = None
    service.last_poll_at = None
    service._ping_heartbeat = lambda: None
    return service


def test_a_finished_store_job_marks_a_poll_before_its_final_heartbeat(monkeypatch):
    service = _service()
    service.last_poll_at = 1.0
    pings = []
    service._ping_heartbeat = lambda: pings.append(service.last_poll_at)
    monkeypatch.setattr(product_intel_worker, "process_job", lambda *args, **kwargs: True)
    monkeypatch.setattr(runner.time, "time", lambda: 999.0)
    service._run_product_intel_job(
        FakeDb(),
        {
            "id": "j1",
            "store_id": "s1",
            "soft_deadline_sec": 60,
            "hard_deadline_sec": 120,
        },
    )
    assert service.last_poll_at == 999.0
    assert pings == [999.0]
