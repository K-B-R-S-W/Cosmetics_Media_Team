from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from competitors import ingest_competitor as ingest
from worker.runner import WorkerService, _scrape_days_from_details


def test_normalize_scrape_days():
    assert ingest.normalize_scrape_days(7) == 7
    assert ingest.normalize_scrape_days("14") == 14
    assert ingest.normalize_scrape_days(30) == 30
    assert ingest.normalize_scrape_days(None) is None
    assert ingest.normalize_scrape_days("") is None
    assert ingest.normalize_scrape_days("x") is None
    assert ingest.normalize_scrape_days(0) is None
    assert ingest.normalize_scrape_days(-3) is None


def test_ingest_all_active_competitors_passes_days(monkeypatch):
    db = MagicMock()
    monkeypatch.setattr(ingest, "get_db", lambda: db)
    monkeypatch.setattr(ingest, "_active_targets", lambda: [
        {"platform": "instagram", "handle": "spa", "name": "Spa", "is_own": False},
    ])
    calls = []

    def fake_ingest(*_args, **kwargs):
        calls.append(kwargs)
        return {"added": 1, "skipped": False, "run_id": None, "skipped_items": 0}

    monkeypatch.setattr(ingest, "ingest_competitor", fake_ingest)
    result = ingest.ingest_all_active_competitors(n=5, force=True, batch_run_id="run-1", days=14)
    assert result["posts_added"] == 1
    assert calls[0]["days"] == 14


def test_ingest_competitor_passes_from_date_for_days(monkeypatch):
    calls = []

    def fake_fetch(platform, account, n, **kwargs):
        calls.append(kwargs)
        return []

    monkeypatch.setattr("competitors.apify_client.fetch_competitor_posts", fake_fetch)
    monkeypatch.setattr("competitors.apify_client.fetch_instagram_profile_stats", lambda _account: {})
    monkeypatch.setattr(ingest, "_fetch_with_retry", lambda call: call())
    monkeypatch.setattr(ingest, "_is_own_target", lambda *_args: False)
    monkeypatch.setattr(ingest, "_insert_posts_with_history", lambda *_args, **_kwargs: 0)
    monkeypatch.setattr(ingest, "_log_run", lambda *_args, **_kwargs: "run-1")
    monkeypatch.setattr(ingest, "_write_account_snapshot", lambda *_args, **_kwargs: None)

    ingest.ingest_competitor("instagram", "spa", n=5, force=True, allow_own=True, days=14)
    assert calls[0]["from_date"] == (datetime.now(timezone.utc) - timedelta(days=14)).date()

    ingest.ingest_competitor("instagram", "spa", n=5, force=True, allow_own=True)
    assert calls[1]["from_date"] is None


def test_run_scraper_run_reads_details_days(monkeypatch):
    table = MagicMock()
    table.update.return_value.eq.return_value.eq.return_value.execute.return_value = MagicMock()
    table.select.return_value.eq.return_value.limit.return_value.execute.return_value = SimpleNamespace(data=[
        {
            "id": "run-1",
            "status": "running",
            "worker_id": "worker-1",
            "run_type": "competitor_posts",
            "details": {"days": 30},
        },
    ])
    db = MagicMock()
    db.table.return_value = table
    monkeypatch.setattr(ingest, "get_db", lambda: db)
    monkeypatch.setattr(ingest, "make_worker_id", lambda: "worker-1")
    calls = []

    def fake_all(**kwargs):
        calls.append(kwargs)
        return {"posts_added": 1}

    monkeypatch.setattr(ingest, "ingest_all_active_competitors", fake_all)
    result = ingest.run_scraper_run("run-1")
    assert result["claimed"] is True
    assert calls[0]["days"] == 30


def test_worker_scraper_claim_passes_details_days(monkeypatch):
    db = MagicMock()
    db.rpc.return_value.execute.return_value = SimpleNamespace(data=[
        {"id": "run-1", "platform": "all", "run_type": "competitor_posts", "details": {"days": 7}},
    ])
    service = WorkerService.__new__(WorkerService)
    service.claim_manager = MagicMock(worker_id="worker-1")
    service.runtime_config = SimpleNamespace(scraper_hard_timeout_sec=1800)
    service._deploy_paused = MagicMock(return_value=False)
    calls = []

    def fake_all(**kwargs):
        calls.append(kwargs)
        return {"posts_added": 1, "ads_added": 0, "errors": []}

    monkeypatch.setattr("competitors.ingest_competitor.ingest_all_active_competitors", fake_all)
    service._process_pending_scrapers(db)
    assert calls[0]["days"] == 7


@pytest.mark.parametrize(
    ("details", "expected"),
    [
        ({"days": 7}, 7),
        ({"days": "14"}, 14),
        ({}, None),
        (None, None),
        ({"days": -1}, None),
    ],
)
def test_scrape_days_from_details(details, expected):
    assert _scrape_days_from_details(details) == expected
