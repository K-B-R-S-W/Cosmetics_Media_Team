import inspect
from datetime import date
from unittest.mock import MagicMock, patch

import pytest

from scrapers.single_post import refetch_single_post_metrics
from competitors.apify_client import _filter_by_date_range
from worker.job_claim import JobCancelled, JobClaimManager
from worker.orchestrator import JobContext
from worker.runner import WorkerService
from prediction.retrieval import fetch_comparable_pools
from prediction.calibration import PredictionCalibrator
from prediction.what_if import create_preproduction_baseline, run_preproduction_simulation
from prediction.timing import get_timing_fit


def test_single_post_tiktok_apify_integration():
    mock_item = {
        "id": "123456",
        "playCount": 50000,
        "diggCount": 2500,
        "commentCount": 120,
        "shareCount": 45,
        "collectCount": 80,
    }
    with patch("competitors.apify_client._call_actor_with_failover", return_value=[mock_item]) as mock_call:
        metrics = refetch_single_post_metrics("tiktok", "https://www.tiktok.com/@cosmetics.lk/video/123456")
        assert metrics["actual_views"] == 50000
        assert metrics["actual_likes"] == 2500
        assert metrics["actual_comments"] == 120
        assert metrics["actual_shares"] == 45
        assert metrics["actual_saves"] == 80
        assert mock_call.called


def test_single_post_instagram_apify_integration():
    mock_item = {
        "id": "C9999",
        "shortCode": "C9999",
        "videoPlayCount": 15000,
        "likesCount": 800,
        "commentsCount": 40,
    }
    with patch("competitors.apify_client._call_actor_with_failover", return_value=[mock_item]) as mock_call:
        metrics = refetch_single_post_metrics("instagram", "https://www.instagram.com/reel/C9999/")
        assert metrics["actual_views"] == 15000
        assert metrics["actual_likes"] == 800
        assert metrics["actual_comments"] == 40
        assert mock_call.called


def test_apify_date_filter_range_handling():
    posts = [
        {"id": "1", "posted_at": "2026-03-01T10:00:00Z"},
        {"id": "2", "posted_at": None},
        {"id": "3", "posted_at": "invalid-timestamp"},
        {"id": "4", "posted_at": "2026-03-05T10:00:00Z"},
    ]
    # Filter between March 2 and March 6 - post 4 is inside, post 1 is before (dropped), posts 2 & 3 preserved
    filtered = _filter_by_date_range(posts, from_date=date(2026, 3, 2), to_date=date(2026, 3, 6))
    ids = [p["id"] for p in filtered]
    assert "4" in ids
    assert "2" in ids
    assert "3" in ids
    assert "1" not in ids

    # When no date filter is provided, all posts pass through
    unfiltered = _filter_by_date_range(posts, from_date=None, to_date=None)
    assert len(unfiltered) == 4


def test_job_claim_rpc_is_required_for_atomic_claiming():
    manager = JobClaimManager(worker_id="test-worker")

    # 1. Test RPC success branch
    mock_rpc_db = MagicMock()
    mock_rpc_db.rpc.return_value.execute.return_value.data = [
        {"id": "job-123", "video_id": "vid-456", "target_platforms": ["tiktok"]}
    ]
    claim = manager.claim_next_job(db_client=mock_rpc_db)
    assert claim is not None
    assert claim.job_id == "job-123"
    assert claim.video_id == "vid-456"
    assert mock_rpc_db.rpc.called

    # 2. Test RPC empty (no queued jobs)
    mock_empty_rpc_db = MagicMock()
    mock_empty_rpc_db.rpc.return_value.execute.return_value.data = []
    claim_empty = manager.claim_next_job(db_client=mock_empty_rpc_db)
    assert claim_empty is None

    # 3. RPC failure must fail closed; the REST fallback was race-prone.
    mock_fallback_db = MagicMock()
    mock_fallback_db.rpc.side_effect = Exception("RPC not found")
    mock_fallback_db.table.return_value.select.return_value.eq.return_value.order.return_value.limit.return_value.execute.return_value.data = [
        {"id": "job-789", "video_id": "vid-101", "target_platforms": ["instagram"]}
    ]
    mock_fallback_db.table.return_value.update.return_value.eq.return_value.eq.return_value.execute.return_value.data = [
        {"id": "job-789", "video_id": "vid-101", "target_platforms": ["instagram"]}
    ]
    claim_fallback = manager.claim_next_job(db_client=mock_fallback_db)
    assert claim_fallback is None
    assert not mock_fallback_db.table.called


def test_progress_update_stops_when_job_is_no_longer_running():
    manager = JobClaimManager(worker_id="test-worker")
    db = MagicMock()
    query = MagicMock()
    db.table.return_value.update.return_value = query
    query.eq.return_value = query
    query.execute.return_value.data = []

    assert manager.update_progress("job-1", "preprocessing", 15, db_client=db) is False
    query.eq.assert_any_call("status", "running")

    ctx = JobContext(
        job_id="job-1", video_id="video-1", video_path="video.mp4",
        target_platforms=["tiktok"], claim_manager=manager, db_client=db,
    )
    with pytest.raises(JobCancelled):
        ctx.report_progress("preprocessing", 15)


def test_runner_clears_error_on_recovery():
    with patch.object(WorkerService, "_ping_heartbeat"):
        service = WorkerService()
        service.set_error("Error 500", "Something failed")
        assert service.system_status == "SYSTEM OFFLINE"
        assert service.status_code == "Error 500"
        assert service.last_error == "Something failed"

        service.clear_error()
        assert service.system_status == "SYSTEM ONLINE"
        assert service.status_code == "200 OK"
        assert service.last_error is None


def test_prediction_defaults_general_category():
    # Verify retrieval.py signature default
    sig_retrieval = inspect.signature(fetch_comparable_pools)
    assert sig_retrieval.parameters["product_category"].default == "general"

    # Verify calibration.py signature default
    sig_calibration = inspect.signature(PredictionCalibrator.fetch_calibration_factor)
    assert sig_calibration.parameters["product_category"].default == "general"

    # Verify what_if.py signature defaults
    sig_what_if_base = inspect.signature(create_preproduction_baseline)
    assert sig_what_if_base.parameters["product_category"].default == "general"

    sig_what_if_sim = inspect.signature(run_preproduction_simulation)
    assert sig_what_if_sim.parameters["product_category"].default == "general"


def test_calibration_error_calculation_guard():
    records = [
        {"error_pct": 10.5, "within_predicted_range": True, "actual_views": 100, "predicted_p25": 80, "predicted_p75": 150},
        {"error_pct": None, "within_predicted_range": False, "actual_views": 200, "predicted_p25": 80, "predicted_p75": 150},
    ]
    metrics = PredictionCalibrator.compute_calibration("instagram", "product", records, product_category="general")
    assert metrics.mape == 10.5
    assert metrics.sample_count == 2


def test_timing_fit_signature_no_db_path():
    sig = inspect.signature(get_timing_fit)
    assert "db_path" not in sig.parameters
    assert "platform" in sig.parameters
    assert "content_type" in sig.parameters


def test_supabase_schema_contains_all_fixes():
    from pathlib import Path
    schema_path = Path(__file__).resolve().parent.parent / "db" / "supabase_schema.sql"
    with open(schema_path, "r", encoding="utf-8") as f:
        schema = f.read()

    assert "CREATE EXTENSION IF NOT EXISTS vector;" in schema
    assert "CREATE TABLE IF NOT EXISTS content_embeddings" in schema
    assert "content_sha256 TEXT" in schema
    assert "product_category TEXT" in schema
    assert "scenario_name TEXT" in schema
    assert "video_id UUID REFERENCES videos(id) ON DELETE CASCADE" in schema
    assert "account_handle TEXT NOT NULL" in schema
    assert "claim_next_processing_job" in schema


def test_worker_supabase_heartbeat_upsert(tmp_path):
    mock_db = MagicMock()
    mock_table = MagicMock()
    mock_db.table.return_value = mock_table
    mock_table.upsert.return_value.execute.return_value = MagicMock()

    with patch("db.client.get_db", return_value=mock_db):
        service = WorkerService()
        service.heartbeat_file = tmp_path / "worker_heartbeat.json"
        service._ping_heartbeat()
        mock_db.table.assert_called_with("settings")
        mock_table.upsert.assert_called()
        call_args = mock_table.upsert.call_args[0][0]
        assert call_args["key"] == "__system_worker_heartbeat"
        assert call_args["value"]["system_status"] == "SYSTEM ONLINE"
        assert "python_path" not in call_args["value"]


def test_worker_storage_file_resolver(tmp_path, monkeypatch):
    from pathlib import Path

    mock_db = MagicMock()
    dummy_bytes = b"fake-video-content-stream"
    seen = {}

    def fake_download(key, dest_path):
        seen["key"] = key
        Path(dest_path).parent.mkdir(parents=True, exist_ok=True)
        Path(dest_path).write_bytes(dummy_bytes)
        return Path(dest_path)

    monkeypatch.setenv("WORKER_DATA_DIR", str(tmp_path))
    monkeypatch.setattr("worker.runner.storage.download_file", fake_download)
    service = WorkerService()
    video_row = {
        "filename": "sample_cloud.mp4",
        "file_path": "uploads/sample_cloud.mp4",
        "storage_path": "uploads/sample_cloud.mp4",
    }
    resolved = service._resolve_video_file(mock_db, video_row, "v-uuid-1234")
    assert resolved is not None
    assert resolved.exists()
    assert resolved.read_bytes() == dummy_bytes
    assert seen["key"] == "uploads/sample_cloud.mp4"
    resolved.unlink(missing_ok=True)


def test_rules_lookup_supabase_cache():
    from agents.rules_lookup import load_rules
    mock_db = MagicMock()
    mock_db.table.return_value.select.return_value.eq.return_value.maybe_single.return_value.execute.return_value = MagicMock(
        data={"value": {"brand": {"prohibitedClaims": "custom claim"}, "cost": {"dailySpendCap": 35.5}}}
    )

    with patch("db.client.get_db", return_value=mock_db):
        rules = load_rules(force_refresh=True)
        assert rules.get("cost", {}).get("dailySpendCap") == 35.5


def test_cost_router_dynamic_budget_lookup():
    from worker.cost_router import CostRouter
    with patch("agents.rules_lookup.load_rules", return_value={"cost": {"dailySpendCap": 42.0}}):
        cr = CostRouter()
        assert cr.daily_budget_usd == 42.0


def test_budget_blocks_new_jobs_when_exceeded(monkeypatch):
    from worker.cost_router import CostRouter

    monkeypatch.delenv("DAILY_BUDGET_USD", raising=False)
    with patch("agents.rules_lookup.load_rules", return_value={}):
        router = CostRouter(daily_budget_usd=1.0, persist=False)
        # 500K input tokens on 3.1 Pro = $1.00, exactly the cap.
        router.log_usage("job-1", "gemini", "gemini-3.1-pro-preview", input_tokens=500_000)

        status = router.budget_status()
        assert status.blocked is True
        assert status.spent_usd == 1.0
        assert status.remaining_usd == 0.0
        assert "Daily budget reached" in status.message
        assert router.can_start_job() is False


def test_budget_allows_jobs_below_the_cap(monkeypatch):
    from worker.cost_router import CostRouter

    monkeypatch.delenv("DAILY_BUDGET_USD", raising=False)
    with patch("agents.rules_lookup.load_rules", return_value={}):
        router = CostRouter(daily_budget_usd=5.0, persist=False)
        record = router.log_usage(
            "job-2", "gemini", "gemini-3.1-pro-preview",
            input_tokens=10_000, output_tokens=1_000,
        )

        # 10K * $2/1M + 1K * $12/1M = $0.02 + $0.012
        assert record.estimated_cost_usd == 0.032
        status = router.budget_status()
        assert status.blocked is False
        assert status.message is None
        assert router.can_start_job() is True
        assert router.total_cost_for_job("job-2") == 0.032
