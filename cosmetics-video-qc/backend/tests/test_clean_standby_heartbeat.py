"""RUN 4 / Step 2: the worker writes a clean-exit marker before it stops.

The frontend can only show Standby immediately if the final heartbeat says the
stop was deliberate. Without this marker a stale heartbeat is indistinguishable
from a crash, and the badge must stay red.
"""

from __future__ import annotations

from types import SimpleNamespace

import worker.runner as runner


def _service(pings):
    service = runner.WorkerService.__new__(runner.WorkerService)
    service.system_status = "SYSTEM ONLINE"
    service.worker_state = "polling"
    service.model_state = "Active"
    service.status_code = "200 OK"
    service.last_error = None
    service.claim_manager = SimpleNamespace(worker_id="worker-1")
    service.last_poll_at = 1.0
    service.last_job_finished_at = None
    service.last_job_status = None
    service.consecutive_degraded_or_failed_jobs = 0
    service.active_work = None
    service.job_hard_timeout_sec = 1800
    service.host = "host-a"
    service.worker_kind = "fly"
    service.clean_exit = False
    service.exited_at = None
    # Record payloads instead of touching a file or Supabase.
    service._ping_heartbeat = lambda: pings.append(service._heartbeat_payload())
    return service


def test_the_marker_is_written_on_a_clean_exit():
    pings = []
    service = _service(pings)

    service._mark_clean_standby()

    assert service.clean_exit is True
    assert service.exited_at is not None
    payload = pings[-1]
    assert payload["clean_exit"] is True
    assert payload["system_status"] == "SYSTEM STANDBY"
    assert payload["worker"] == "standby"
    assert payload["status"] == "200 OK"
    assert payload["exited_at"] == service.exited_at


def test_a_normal_heartbeat_has_no_clean_exit_marker():
    pings = []
    service = _service(pings)
    payload = service._heartbeat_payload()
    assert payload["clean_exit"] is False
    assert payload["exited_at"] is None


def test_a_failing_final_heartbeat_never_blocks_the_exit():
    service = _service([])

    def boom():
        raise RuntimeError("db down")

    service._ping_heartbeat = boom
    service._mark_clean_standby()  # must not raise
    assert service.clean_exit is True


def test_the_idle_exit_calls_the_marker(monkeypatch):
    # Source-level guarantee: the marker is on the idle-exit path, not somewhere
    # that a clean stop could skip.
    import inspect

    source = inspect.getsource(runner.WorkerService.run_daemon)
    assert "_mark_clean_standby()" in source
    # CHECKPOINT 17: the message names every queue now (Product Intel runs on the
    # same worker). The ORDER is what this test pins: the idle log precedes the
    # marker, so the marker can only be written after the re-check said empty.
    idle_log = "Idle exit: all queues (analysis, scrapers, checks, "
    assert idle_log in source
    assert source.index(idle_log) < source.index("_mark_clean_standby()")
