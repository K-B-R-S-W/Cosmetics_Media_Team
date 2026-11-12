"""V5 H3 — real-data-only scorer, timing buckets, and shared thresholds."""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from unittest.mock import MagicMock, patch

from intelligence.presenter import PresenterSignature
from intelligence.similarity import NoveltyScoreResult
from prediction.limits import MIN_SAMPLE, MIN_TIMING_SAMPLE
from prediction.retrieval import ComparablePoolsResult, fetch_comparable_pools
from prediction.scorer import PerformancePredictor
from prediction.timing import get_timing_fit, get_top_timing_windows

NOVELTY = NoveltyScoreResult(novelty_score=85.0, repetition_risk="LOW")
PRESENTER = PresenterSignature(cluster_id="talent_001", is_new_presenter=False, confidence_spread_multiplier=0.8)
POOL_10 = [10000, 12000, 15000, 18000, 20000, 22000, 25000, 28000, 30000, 32000]


def _predict(own=None, competitor=None, **kwargs):
    return PerformancePredictor.predict_performance(
        platform="instagram",
        own_post_views=own or [],
        competitor_post_views=competitor or [],
        novelty_result=NOVELTY,
        presenter_signature=PRESENTER,
        qc_passed=True,
        product_category="skincare",
        **kwargs,
    )


def test_below_minimum_returns_insufficient_data_without_a_forecast():
    result = _predict(own=[10000, 12000, 15000, 18000])
    assert result.status == "insufficient_data"
    assert result.p25_views is None
    assert result.p50_views is None
    assert result.p75_views is None
    assert result.confidence_score is None
    assert result.reason == (
        "Not enough data to forecast: found 4 of 10 needed instagram skincare posts "
        "(own 4, competitor 0)."
    )


def test_a_pool_at_the_minimum_scores():
    result = _predict(own=POOL_10)
    assert result.status == "ok"
    assert result.p50_views and result.p50_views > 0
    assert result.p25_views is not None
    assert result.p75_views is not None
    assert result.confidence_score is not None


def test_the_500_floor_is_gone_even_for_low_real_views():
    result = _predict(own=[10, 11, 12, 13, 14, 15, 16, 17, 18, 19])
    assert result.status == "ok"
    assert result.p25_views == 12
    assert result.p25_views < 500


def test_the_builtin_fallback_lists_are_gone_from_retrieval():
    db = MagicMock()
    table = MagicMock()
    db.table.return_value = table
    table.select.return_value = table
    table.eq.return_value = table
    table.or_.return_value = table
    table.gt.return_value = table
    table.order.return_value = table
    table.limit.return_value = table
    table.execute.return_value = MagicMock(data=[])

    result = fetch_comparable_pools(platform="instagram", content_type="product", product_category="skincare", db=db)
    assert result.own_post_views == []
    assert result.competitor_post_views == []
    assert result.own_match_tier == "no_data"
    assert result.competitor_match_tier == "no_data"
    assert isinstance(result, ComparablePoolsResult)


def test_timing_fit_requires_five_posts_in_the_target_bucket():
    thin_db = MagicMock()
    thin_table = MagicMock()
    thin_db.table.return_value = thin_table
    thin_table.select.return_value = thin_table
    thin_table.eq.return_value = thin_table
    thin_table.or_.return_value = thin_table
    thin_table.execute.side_effect = [
        MagicMock(data=[
            {"posted_at": "2026-09-10T18:30:00Z", "likes": 100, "comments": 5, "shares": 2, "views": 5000},
            {"posted_at": "2026-09-10T18:40:00Z", "likes": 100, "comments": 5, "shares": 2, "views": 5000},
            {"posted_at": "2026-09-10T18:50:00Z", "likes": 100, "comments": 5, "shares": 2, "views": 5000},
        ]),
        MagicMock(data=[]),
    ]
    with patch("prediction.timing.get_db", return_value=thin_db):
        thin = get_timing_fit(platform="instagram", content_type="product", posting_time=datetime(2026, 9, 10, 18, 30))
    assert thin["sample_size"] == 3
    assert thin["avg_engagement_rate_in_bucket"] is None
    assert "Not enough data" in thin["note"]

    real_db = MagicMock()
    real_table = MagicMock()
    real_db.table.return_value = real_table
    real_table.select.return_value = real_table
    real_table.eq.return_value = real_table
    real_table.or_.return_value = real_table
    real_table.execute.side_effect = [
        MagicMock(data=[
            {"posted_at": f"2026-09-10T18:{minute:02d}:00Z", "likes": 100, "comments": 5, "shares": 2, "views": 5000}
            for minute in (5, 15, 25, 35, 45)
        ]),
        MagicMock(data=[]),
    ]
    with patch("prediction.timing.get_db", return_value=real_db):
        real = get_timing_fit(platform="instagram", content_type="product", posting_time=datetime(2026, 9, 10, 18, 30))
    assert real["sample_size"] == 5
    assert real["avg_engagement_rate_in_bucket"] is not None
    assert "Not enough data" not in real["note"]


def test_top_timing_windows_has_no_default_windows():
    db = MagicMock()
    table = MagicMock()
    db.table.return_value = table
    table.select.return_value = table
    table.eq.return_value = table
    table.or_.return_value = table
    table.execute.return_value = MagicMock(data=[])
    assert get_top_timing_windows(platform="instagram", content_type="product", db=db) == []


def test_shared_thresholds_match_the_single_json_source():
    path = Path(__file__).resolve().parents[2] / "shared" / "forecast_limits.json"
    with open(path, "r", encoding="utf-8") as handle:
        shared = json.load(handle)
    assert MIN_SAMPLE == shared["min_sample"] == 10
    assert MIN_TIMING_SAMPLE == shared["min_timing_sample"] == 5
