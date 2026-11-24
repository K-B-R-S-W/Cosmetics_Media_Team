from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from worker.idle_exit import IdleExitPolicy
from worker.runner import WorkerService, _idle_exit_sec_from_env


class FakeClock:
    def __init__(self) -> None:
        self.mono = 0.0

    def monotonic(self) -> float:
        return self.mono

    def sleep(self, seconds: float) -> None:
        self.mono += seconds


def _bare_service(*, idle_exit_sec: float) -> WorkerService:
    service = WorkerService.__new__(WorkerService)
    service.poll_interval_sec = 1.0
    service.idle_exit_sec = idle_exit_sec
    service.running = True
    service.active_job_id = None
    service.claim_manager = MagicMock(worker_id="test-worker")
    service.cost_router = MagicMock()
    service.cost_router.budget_status.return_value = SimpleNamespace(blocked=False, message=None)
    service.heartbeat_monitor = MagicMock()
    service._ping_heartbeat = MagicMock()
    service._deploy_paused = MagicMock(return_value=False)
    service._process_pending_scrapers = MagicMock(return_value=None)
    service._recover_stale_jobs = MagicMock()
    service._reap_stale_scrapers = MagicMock()
    service._queues_have_work = MagicMock(return_value=False)
    service.claim_manager.claim_next_job = MagicMock(return_value=None)
    service.runtime_config = SimpleNamespace(job_hard_timeout_sec=1800)
    return service


def test_flag_unset_or_zero_never_exits(monkeypatch):
    monkeypatch.delenv("WORKER_IDLE_EXIT_SEC", raising=False)
    assert _idle_exit_sec_from_env() == 0.0
    monkeypatch.setenv("WORKER_IDLE_EXIT_SEC", "0")
    assert _idle_exit_sec_from_env() == 0.0
    policy = IdleExitPolicy(0)
    for now in range(0, 120, 10):
        assert policy.observe(now, queue_empty=True) is False


def test_invalid_flag_disables_idle_exit(monkeypatch, caplog):
    monkeypatch.setenv("WORKER_IDLE_EXIT_SEC", "not-a-number")
    with caplog.at_level("WARNING"):
        assert _idle_exit_sec_from_env() == 0.0
    assert "not a number" in caplog.text


def test_exits_only_after_the_grace_period_with_both_queues_empty():
    policy = IdleExitPolicy(10)
    assert policy.observe(100, queue_empty=True) is False
    assert policy.observe(109.9, queue_empty=True) is False
    assert policy.observe(110, queue_empty=True) is True


def test_a_job_arriving_during_the_grace_prevents_the_exit():
    policy = IdleExitPolicy(10)
    assert policy.observe(100, queue_empty=True) is False
    assert policy.observe(104, queue_empty=False) is False
    assert policy.observe(109, queue_empty=True) is False
    assert policy.observe(114, queue_empty=True) is False
    assert policy.observe(119, queue_empty=True) is True


def test_an_active_job_prevents_the_exit():
    policy = IdleExitPolicy(10)
    assert policy.observe(100, queue_empty=True, active_job=True) is False
    assert policy.observe(105, queue_empty=True, active_job=True) is False
    assert policy.observe(110, queue_empty=True, active_job=True) is False
    assert policy.idle_since is None


def test_pause_or_budget_gate_clears_the_idle_window(caplog):
    service = _bare_service(idle_exit_sec=10)
    policy = IdleExitPolicy(10)
    assert policy.observe(100, queue_empty=True) is False
    with caplog.at_level("INFO"):
        service._keep_alive_for_gate(policy, "the deployment pause gate is on")
    assert policy.idle_since is None
    assert "Idle exit suppressed" in caplog.text


def test_run_daemon_exits_zero_and_stops_the_heartbeat_after_the_grace(monkeypatch):
    service = _bare_service(idle_exit_sec=5)
    clock = FakeClock()
    monkeypatch.setattr("worker.runner.time.time", lambda: 1000.0)
    monkeypatch.setattr("worker.runner.time.monotonic", clock.monotonic)
    monkeypatch.setattr("worker.runner.time.sleep", clock.sleep)
    monkeypatch.setattr("config.api_keys.GEMINI_KEY.reload_key", lambda: None)
    # RUN 16: run_daemon() calls log_media_tools() at startup, which really runs
    # `ffmpeg -version` / `ffprobe -version`. On POSIX, subprocess.run(timeout=...)
    # enters Popen.wait(timeout)'s polling loop when the child closes its pipes before
    # it exits, and that loop calls time.sleep — the very function patched above. The
    # real wall time then lands in the fake clock and breaks the exact assertion below.
    monkeypatch.setattr("worker.runner.log_media_tools", lambda: [])

    with patch("db.client.get_db", return_value=MagicMock()):
        code = service.run_daemon()

    assert code == 0
    assert clock.mono == 5
    service._ping_heartbeat.assert_called()
    service.heartbeat_monitor.stop.assert_called_once()
    first_recovery = service._recover_stale_jobs.call_args_list[0]
    assert first_recovery.kwargs == {"allow_idle_cutoff": False}


def test_run_daemon_once_processes_one_pass_and_exits_zero(monkeypatch):
    service = _bare_service(idle_exit_sec=0)
    clock = FakeClock()
    monkeypatch.setattr("worker.runner.time.time", lambda: 1000.0)
    monkeypatch.setattr("worker.runner.time.monotonic", clock.monotonic)
    monkeypatch.setattr("worker.runner.time.sleep", clock.sleep)
    monkeypatch.setattr("config.api_keys.GEMINI_KEY.reload_key", lambda: None)
    # RUN 16: same reason as the test above — no real media-tool subprocess may run
    # while the clock is faked.
    monkeypatch.setattr("worker.runner.log_media_tools", lambda: [])

    with patch("db.client.get_db", return_value=MagicMock()):
        code = service.run_daemon(once=True)

    assert code == 0
    assert clock.mono == 0
    service._process_pending_scrapers.assert_called_once()
    service.claim_manager.claim_next_job.assert_called_once()
    service.heartbeat_monitor.stop.assert_called_once()
