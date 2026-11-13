"""C3/R2-1 — the heartbeat must carry state written by the MAIN loop, not the thread."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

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
    service.active_work = None
    service.job_hard_timeout_sec = 1800
    service.runtime_config = SimpleNamespace(job_hard_timeout_sec=1800, scraper_hard_timeout_sec=3600)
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


def test_heartbeat_reports_active_work_and_the_job_timeout():
    service = make_service()
    service.active_work = {"kind": "job", "id": "job-1", "started_at": 1000.0}
    payload = service._heartbeat_payload()
    assert payload["active_work"] == {"kind": "job", "id": "job-1", "started_at": 1000.0}
    assert payload["job_hard_timeout_sec"] == 1800


def _lifecycle_service(process_job):
    service = make_service()
    service.orchestrator = SimpleNamespace(process_job=process_job)
    service.claim_manager = SimpleNamespace(
        worker_id="worker-1",
        assert_job_running=lambda *args, **kwargs: True,
        complete_job=lambda *args, **kwargs: True,
    )
    service._save_results_to_supabase = lambda *args, **kwargs: None
    service._resolve_video_file = lambda db, row, video_id: Path(__file__)
    service._record_job_outcome = lambda status: None
    service.clear_error = lambda: None
    service.cost_router = None
    db = MagicMock()
    video_chain = MagicMock()
    video_chain.data = [{"id": "video-1", "file_path": "x.mp4"}]
    db.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value = video_chain
    return service, db


def test_active_work_is_set_inside_process_job_and_cleared_after_success():
    seen = {}

    def process_job(ctx):
        seen["active"] = service.active_work
        return {"status": "completed"}

    service, db = _lifecycle_service(process_job)
    claim = SimpleNamespace(job_id="job-1", video_id="video-1", target_platforms=["tiktok"])
    with patch("worker.runner.cleanup_job_artifacts"):
        service._process_claim_lifecycle(db, claim)

    assert seen["active"]["kind"] == "job"
    assert seen["active"]["id"] == "job-1"
    assert seen["active"]["hard_timeout_sec"] == 1800
    assert isinstance(seen["active"]["started_at"], float)
    assert service.active_work is None


def test_active_work_carries_the_scraper_timeout_and_clears_after_success():
    service = make_service()
    service._deploy_paused = lambda db: False
    service.claim_manager = SimpleNamespace(worker_id="worker-1")
    db = MagicMock()
    db.rpc.return_value.execute.return_value.data = [{
        "id": "run-1",
        "run_type": "competitor_posts",
        "platform": "all",
        "details": {},
    }]
    seen = {}

    def fake_ingest(**kwargs):
        seen["active"] = service.active_work
        return {"posts_added": 1, "errors": [], "per_target": []}

    with patch("competitors.ingest_competitor.ingest_all_active_competitors", fake_ingest):
        assert service._process_pending_scrapers(db) is True

    assert seen["active"]["kind"] == "scraper"
    assert seen["active"]["id"] == "run-1"
    assert seen["active"]["hard_timeout_sec"] == 3600
    assert service.active_work is None


def test_active_work_is_cleared_when_the_scraper_raises():
    service = make_service()
    service._deploy_paused = lambda db: False
    service.claim_manager = SimpleNamespace(worker_id="worker-1")
    db = MagicMock()
    db.rpc.return_value.execute.return_value.data = [{
        "id": "run-1",
        "run_type": "competitor_posts",
        "platform": "all",
        "details": {},
    }]
    seen = {}

    def fake_ingest(**kwargs):
        seen["active"] = service.active_work
        raise RuntimeError("apify exploded")

    with patch("competitors.ingest_competitor.ingest_all_active_competitors", fake_ingest):
        service._process_pending_scrapers(db)

    assert seen["active"]["hard_timeout_sec"] == 3600
    assert service.active_work is None


def test_active_work_is_cleared_when_the_job_raises():
    seen = {}

    def process_job(ctx):
        seen["active"] = service.active_work
        raise RuntimeError("provider exploded")

    service, db = _lifecycle_service(process_job)
    claim = SimpleNamespace(job_id="job-1", video_id="video-1", target_platforms=["tiktok"])
    with patch("worker.runner.cleanup_job_artifacts"):
        service._process_claim_lifecycle(db, claim)

    assert seen["active"]["id"] == "job-1", "active_work must be set before the job runs"
    assert service.active_work is None
