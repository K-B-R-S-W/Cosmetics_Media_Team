"""
tests/test_prediction_feedback.py — Verification of Checkpoint Logging, Deduplication, 3-Tier Cascade, and Calibration Breakdown
Master Spec v1 (§17, §18)
"""
import pytest
from unittest.mock import MagicMock, patch

from intelligence.presenter import PresenterSignature
from intelligence.similarity import NoveltyScoreResult
from prediction.calibration import (
    PredictionCalibrator,
    fetch_calibration_factor,
    get_diagnostic_breakdown,
)
from prediction.feedback import (
    evaluate_and_log_checkpoints,
    log_actual_performance,
)
from prediction.scorer import PerformancePredictor


def test_checkpoint_logging_all_valid_milestones():
    for cp in ("24h", "72h", "7d", "30d"):
        rec = log_actual_performance(
            prediction_run_id="run-001",
            checkpoint=cp,
            actual_views=25000,
            actual_likes=1200,
            predicted_p25=20000,
            predicted_p75=30000,
        )
        assert rec["checkpoint"] == cp
        assert rec["within_predicted_range"] is True
        assert rec["actual_views"] == 25000


def test_checkpoint_logging_legacy_and_invalid_rejected():
    for invalid_cp in ("1h", "6h", "12h", "48h", "custom"):
        with pytest.raises(ValueError, match="Invalid checkpoint"):
            log_actual_performance(
                prediction_run_id="run-002",
                checkpoint=invalid_cp,
                actual_views=10000,
            )


def test_evaluate_and_log_checkpoints_deduplication():
    mock_db = MagicMock()
    mock_runs = MagicMock(data=[
        {
            "id": "run-003",
            "published_post_url": "https://instagram.com/reel/abc12345",
            "post_linked_at": "2026-09-10T10:00:00+00:00",
            "platform": "instagram",
            "p25_views": 10000,
            "p50_views": 15000,
            "p75_views": 20000,
        }
    ])
    mock_actuals = MagicMock(data=[
        {"checkpoint": "24h"},
        {"checkpoint": "72h"},
        {"checkpoint": "7d"},
        {"checkpoint": "30d"},
    ])

    def table_router(table_name):
        tbl = MagicMock()
        if table_name == "prediction_runs":
            tbl.select.return_value.eq.return_value.eq.return_value.not_.is_.return_value.execute.return_value = mock_runs
        elif table_name == "prediction_actuals":
            tbl.select.return_value.eq.return_value.execute.return_value = mock_actuals
        return tbl

    mock_db.table.side_effect = table_router

    results = evaluate_and_log_checkpoints(db=mock_db)
    assert len(results) == 0


def test_evaluate_and_log_checkpoints_unlogged_evaluation():
    mock_db = MagicMock()
    mock_runs = MagicMock(data=[
        {
            "id": "run-004",
            "published_post_url": "https://instagram.com/reel/def67890",
            "post_linked_at": "2026-09-10T10:00:00+00:00",
            "platform": "instagram",
            "p25_views": 15000,
            "p50_views": 20000,
            "p75_views": 25000,
        }
    ])
    mock_actuals = MagicMock(data=[])

    def table_router(table_name):
        tbl = MagicMock()
        if table_name == "prediction_runs":
            tbl.select.return_value.eq.return_value.eq.return_value.not_.is_.return_value.execute.return_value = mock_runs
        elif table_name == "prediction_actuals":
            tbl.select.return_value.eq.return_value.execute.return_value = mock_actuals
            tbl.insert.return_value.execute.return_value = MagicMock()
        return tbl

    mock_db.table.side_effect = table_router

    with patch("prediction.feedback.refetch_single_post_metrics", return_value={
        "actual_views": 22000,
        "actual_likes": 800,
        "actual_comments": 40,
        "actual_shares": 10,
        "actual_saves": 5,
    }):
        with patch("prediction.calibration.PredictionCalibrator.recompute_all_calibrations", return_value=1):
            results = evaluate_and_log_checkpoints(db=mock_db)
            assert len(results) > 0
            assert results[0]["actual_views"] == 22000
            assert results[0]["within_predicted_range"] is True


def test_calibration_computes_mape_and_rates():
    records = [
        {"error_pct": 10.0, "within_predicted_range": True, "actual_views": 25000, "predicted_p25": 20000, "predicted_p75": 30000},
        {"error_pct": 20.0, "within_predicted_range": True, "actual_views": 28000, "predicted_p25": 20000, "predicted_p75": 30000},
        {"error_pct": 40.0, "within_predicted_range": False, "actual_views": 45000, "predicted_p25": 20000, "predicted_p75": 30000},
    ]

    metrics = PredictionCalibrator.compute_calibration("tiktok", "product_review", records)
    assert metrics.sample_count == 3
    assert metrics.mape > 0
    assert metrics.underprediction_rate > 0


def test_calibration_cascade_three_tiers():
    # 1. Exact match (Tier 1)
    mock_db_t1 = MagicMock()
    mock_db_t1.table().select().eq().execute.return_value = MagicMock(data=[
        {
            "content_type": "product",
            "product_category": "skincare",
            "calibration_factor": 1.15,
            "sample_count": 8,
        }
    ])
    f1 = fetch_calibration_factor(
        platform="instagram",
        content_type="product",
        product_category="skincare",
        db=mock_db_t1,
    )
    assert f1 == 1.15

    # 2. Tier 2: format level match
    mock_db_t2 = MagicMock()
    mock_db_t2.table().select().eq().execute.return_value = MagicMock(data=[
        {
            "content_type": "product",
            "product_category": "__ALL__",
            "calibration_factor": 0.92,
            "sample_count": 12,
        }
    ])
    f2 = fetch_calibration_factor(
        platform="instagram",
        content_type="product",
        product_category="skincare",
        db=mock_db_t2,
    )
    assert f2 == 0.92

    # 3. Tier 3: platform level match
    mock_db_t3 = MagicMock()
    mock_db_t3.table().select().eq().execute.return_value = MagicMock(data=[
        {
            "content_type": "__ALL__",
            "product_category": "__ALL__",
            "calibration_factor": 1.05,
            "sample_count": 25,
        }
    ])
    f3 = fetch_calibration_factor(
        platform="instagram",
        content_type="product",
        product_category="skincare",
        db=mock_db_t3,
    )
    assert f3 == 1.05

    # 4. Fallback 1.0 when no tier meets sample >= 5
    mock_db_t4 = MagicMock()
    mock_db_t4.table().select().eq().execute.return_value = MagicMock(data=[
        {
            "content_type": "routine",
            "product_category": "haircare",
            "calibration_factor": 1.25,
            "sample_count": 3,
        }
    ])
    f4 = fetch_calibration_factor(
        platform="youtube",
        content_type="routine",
        product_category="haircare",
        db=mock_db_t4,
    )
    assert f4 == 1.0


def test_scorer_applies_calibration_factor():
    novelty = NoveltyScoreResult(novelty_score=85.0, repetition_risk="LOW")
    presenter = PresenterSignature(cluster_id="talent_001", is_new_presenter=False, confidence_spread_multiplier=0.8)

    uncalibrated = PerformancePredictor.predict_performance(
        platform="instagram",
        own_post_views=[10000, 15000, 20000, 25000, 30000, 35000, 40000, 45000, 50000, 55000],
        competitor_post_views=[15000, 25000, 35000],
        novelty_result=novelty,
        presenter_signature=presenter,
        calibration_factor=1.0,
    )

    calibrated_up = PerformancePredictor.predict_performance(
        platform="instagram",
        own_post_views=[10000, 15000, 20000, 25000, 30000, 35000, 40000, 45000, 50000, 55000],
        competitor_post_views=[15000, 25000, 35000],
        novelty_result=novelty,
        presenter_signature=presenter,
        calibration_factor=1.20,
    )

    calibrated_down = PerformancePredictor.predict_performance(
        platform="instagram",
        own_post_views=[10000, 15000, 20000, 25000, 30000, 35000, 40000, 45000, 50000, 55000],
        competitor_post_views=[15000, 25000, 35000],
        novelty_result=novelty,
        presenter_signature=presenter,
        calibration_factor=0.80,
    )

    assert calibrated_up.p50_views > uncalibrated.p50_views
    assert calibrated_down.p50_views < uncalibrated.p50_views
    assert calibrated_up.calibration_factor == 1.20


def test_diagnostic_breakdown_5_way():
    mock_db = MagicMock()
    mock_actuals = MagicMock(data=[
        {
            "prediction_run_id": "run-1",
            "actual_views": 25000,
            "within_predicted_range": True,
            "error_pct": 10.0,
            "status": "on_time",
            "link_generation": 1,
        },
        {
            "prediction_run_id": "run-2",
            "actual_views": 12000,
            "within_predicted_range": False,
            "error_pct": 25.0,
            "status": "on_time",
            "link_generation": 1,
        },
    ])
    mock_runs = MagicMock(data=[
        {
            "id": "run-1",
            "video_id": "vid-1",
            "platform": "instagram",
            "p25_views": 15000,
            "p75_views": 30000,
            "is_new_presenter": False,
            "content_type": "product",
            "product_category": "skincare",
            "timing_score": 1.10,
            "novelty_penalty_applied": False,
            "link_generation": 1,
            "is_test": False,
        },
        {
            "id": "run-2",
            "video_id": "vid-2",
            "platform": "tiktok",
            "p25_views": 10000,
            "p75_views": 20000,
            "is_new_presenter": True,
            "content_type": "tutorial",
            "product_category": "makeup",
            "timing_score": 0.90,
            "novelty_penalty_applied": True,
            "link_generation": 1,
            "is_test": False,
        },
    ])
    mock_features = MagicMock(data=[
        {
            "post_id": "vid-1",
            "repetition_risk": "LOW",
            "features": {"content_type": "product"},
        },
        {
            "post_id": "vid-2",
            "repetition_risk": "HIGH",
            "features": {"content_type": "tutorial"},
        },
    ])

    def table_router(table_name):
        tbl = MagicMock()
        if table_name == "prediction_actuals":
            tbl.select.return_value.execute.return_value = mock_actuals
        elif table_name == "prediction_runs":
            tbl.select.return_value.execute.return_value = mock_runs
        elif table_name == "content_features":
            tbl.select.return_value.eq.return_value.execute.return_value = mock_features
        return tbl

    mock_db.table.side_effect = table_router

    breakdown = get_diagnostic_breakdown(db=mock_db)
    assert breakdown["total_checkpoints"] == 2
    assert breakdown["global_mape"] > 0
    assert "by_presenter_tier" in breakdown
    assert "by_novelty_risk" in breakdown
    assert "by_content_format" in breakdown
    assert "by_timing_fit" in breakdown
    assert "by_platform" in breakdown
    assert len(breakdown["by_presenter_tier"]) == 2



def test_a_failed_metrics_read_is_not_logged_as_zero_views():
    mock_db = MagicMock()
    mock_runs = MagicMock(data=[
        {
            "id": "run-fail",
            "published_post_url": "https://www.facebook.com/reel/123456789/",
            "post_linked_at": "2026-09-10T10:00:00+00:00",
            "platform": "facebook",
            "p25_views": 1000,
            "p50_views": 2000,
            "p75_views": 3000,
        }
    ])
    inserted = []

    def table_router(table_name):
        tbl = MagicMock()
        if table_name == "prediction_runs":
            tbl.select.return_value.eq.return_value.eq.return_value.not_.is_.return_value.execute.return_value = mock_runs
        elif table_name == "prediction_actuals":
            tbl.select.return_value.eq.return_value.execute.return_value = MagicMock(data=[])
            tbl.insert.side_effect = lambda row: inserted.append(row) or MagicMock()
        return tbl

    mock_db.table.side_effect = table_router
    with patch("prediction.feedback.refetch_single_post_metrics", side_effect=RuntimeError("facebook metrics unavailable")):
        with patch("prediction.calibration.PredictionCalibrator.recompute_all_calibrations") as recompute:
            results = evaluate_and_log_checkpoints(db=mock_db)
    assert results == []
    assert inserted == []
    recompute.assert_not_called()
