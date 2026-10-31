from unittest.mock import MagicMock, patch

from worker.job_claim import JobClaimManager
from worker.runner import WorkerService


def test_scraper_reaper_closes_only_local_dead_or_stale_uncheckable_rows():
    rows = [
        {"id": "local-dead", "status": "running", "worker_id": "current-boot-10-a", "started_at": "2099-01-01T00:00:00+00:00"},
        {"id": "other-host", "status": "running", "worker_id": "retired-boot-11-b", "started_at": "2000-01-01T00:00:00+00:00"},
        {"id": "legacy-stale", "status": "running", "worker_id": "legacy", "started_at": "2000-01-01T00:00:00+00:00"},
        {"id": "legacy-fresh", "status": "running", "worker_id": "legacy", "started_at": "2099-01-01T00:00:00+00:00"},
        {"id": "queued-stale", "status": "queued", "worker_id": None, "started_at": "2000-01-01T00:00:00+00:00"},
    ]
    query = MagicMock()
    query.select.return_value.in_.return_value.execute.return_value.data = rows
    query.update.return_value.eq.return_value.eq.return_value.execute.return_value.data = [{}]
    query.update.return_value.eq.return_value.eq.return_value.is_.return_value.execute.return_value.data = [{}]
    db = MagicMock()
    db.table.return_value = query
    service = WorkerService.__new__(WorkerService)
    service.claim_manager = JobClaimManager(worker_id="current-boot-99-worker")

    with patch("worker.runner.socket.gethostname", return_value="current"), patch(
        "worker.runner.local_worker_is_alive", return_value=False
    ) as alive:
        service._reap_stale_scrapers(db)

    assert query.update.call_count == 3
    assert alive.call_count == 1


def test_scraper_reaper_leaves_live_local_owner_untouched():
    query = MagicMock()
    query.select.return_value.in_.return_value.execute.return_value.data = [{
        "id": "live", "status": "running", "worker_id": "current-boot-10-a",
        "started_at": "2000-01-01T00:00:00+00:00",
    }]
    db = MagicMock()
    db.table.return_value = query
    service = WorkerService.__new__(WorkerService)

    with patch("worker.runner.socket.gethostname", return_value="current"), patch(
        "worker.runner.local_worker_is_alive", return_value=True
    ):
        service._reap_stale_scrapers(db)

    query.update.assert_not_called()
