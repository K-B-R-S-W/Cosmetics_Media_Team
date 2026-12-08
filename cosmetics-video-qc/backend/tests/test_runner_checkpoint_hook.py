from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from worker.runner import WorkerService, running_job_kind


def _make_bare_service() -> WorkerService:
    svc = object.__new__(WorkerService)
    svc.running = True
    svc.active_work = None
    svc.active_job_id = None
    svc.poll_interval_sec = 0.01
    svc.idle_exit_sec = 0.0
    svc.claim_manager = SimpleNamespace(worker_id="worker-test-1", claim_next_job=MagicMock(return_value=None))
    svc.cost_router = SimpleNamespace(budget_status=MagicMock(return_value=SimpleNamespace(blocked=False, message="")))
    svc.heartbeat_monitor = SimpleNamespace(start=MagicMock(), stop=MagicMock())
    svc.poll_backoff = SimpleNamespace(on_idle=MagicMock(return_value=0.0), on_work=MagicMock(return_value=0.0))
    svc._clock = MagicMock(return_value=0.0)
    svc._db_failure_since = None
    svc._interrupted_checks_recovered = True
    svc._deploy_pause_ttl_sec = 0.0
    return svc


class _StrictNoCallDB:
    def table(self, name: str):
        raise AssertionError(f"Unexpected DB table call when flag is off: {name}")

    def rpc(self, name: str, params=None):
        raise AssertionError(f"Unexpected DB rpc call when flag is off: {name}")


def test_running_job_kind_recognizes_prediction_checkpoint():
    assert running_job_kind({"kind": "prediction_checkpoint"}) == "prediction_checkpoint"


def test_flag_off_makes_zero_db_calls_for_checkpoints(monkeypatch):
    monkeypatch.delenv("PREDICTION_CHECKPOINT_WORKER_ENABLED", raising=False)
    svc = _make_bare_service()
    db = _StrictNoCallDB()

    assert svc._prediction_checkpoints_have_work(db) is False
    assert svc._process_prediction_checkpoint_job(db, deploy_paused=False) is False
    assert svc.active_work is None


def test_deploy_paused_or_stopping_blocks_checkpoint_job(monkeypatch):
    monkeypatch.setenv("PREDICTION_CHECKPOINT_WORKER_ENABLED", "true")
    svc = _make_bare_service()
    db = _StrictNoCallDB()

    assert svc._process_prediction_checkpoint_job(db, deploy_paused=True) is False
    svc.running = False
    assert svc._process_prediction_checkpoint_job(db, deploy_paused=False) is False


def test_queues_have_work_respects_flag(monkeypatch):
    svc = _make_bare_service()
    svc._other_queues_have_work = MagicMock(return_value=False)
    svc._product_intel_has_work = MagicMock(return_value=False)

    monkeypatch.delenv("PREDICTION_CHECKPOINT_WORKER_ENABLED", raising=False)
    with patch("prediction.checkpoint_jobs.has_claimable_checkpoint_jobs", return_value=True) as mock_probe:
        assert svc._queues_have_work(object()) is False
        mock_probe.assert_not_called()

    monkeypatch.setenv("PREDICTION_CHECKPOINT_WORKER_ENABLED", "true")
    with patch("prediction.checkpoint_jobs.has_claimable_checkpoint_jobs", return_value=True) as mock_probe:
        assert svc._queues_have_work(object()) is True
        mock_probe.assert_called_once()


def test_budget_blocked_still_allows_checkpoint_job_and_blocks_analyzer(monkeypatch):
    monkeypatch.setenv("PREDICTION_CHECKPOINT_WORKER_ENABLED", "true")
    svc = _make_bare_service()
    svc.cost_router.budget_status = MagicMock(
        return_value=SimpleNamespace(blocked=True, message="Daily budget reached")
    )
    svc._mark_poll = MagicMock()
    svc._ping_heartbeat = MagicMock()
    svc._startup_recovery = MagicMock(side_effect=lambda db: db)
    svc._maybe_recover_interrupted_checks = MagicMock(side_effect=lambda db: db)
    svc._retry_db = MagicMock(side_effect=lambda fn: fn(object()))
    svc._deploy_paused = MagicMock(return_value=False)
    svc._process_pending_scrapers = MagicMock(return_value=False)
    svc._process_pending_check_runs = MagicMock(return_value=False)
    svc._process_product_intel_jobs = MagicMock(return_value=False)
    svc._keep_alive_for_gate = MagicMock()
    svc._recover_stale_jobs = MagicMock()
    svc._reap_stale_scrapers = MagicMock()

    seen_active_work = []

    def _fake_process(db, worker_id):
        seen_active_work.append(dict(svc.active_work or {}))
        return {"did_work": True, "outcome": "completed"}

    with (
        patch("db.client.get_db", return_value=object()),
        patch("worker.runner.log_media_tools"),
        patch("prediction.checkpoint_jobs.process_one_checkpoint_job", side_effect=_fake_process) as mock_proc,
    ):
        svc.run_daemon(once=True)

    svc.claim_manager.claim_next_job.assert_not_called()
    mock_proc.assert_called_once()
    assert seen_active_work and seen_active_work[0]["kind"] == "prediction_checkpoint"
    assert svc.active_work is None
