from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from intelligence.presenter import PresenterSignature
from intelligence.similarity import NoveltyScoreResult
from prediction.retrieval import (
    ComparablePoolsResult,
    fetch_comparable_pools,
    normalize_platform,
)
from prediction.scorer import PerformancePredictor, PredictionForecast
from prediction.timing import get_top_timing_windows
from prediction.what_if import (
    WhatIfSimulator,
    create_preproduction_baseline,
    run_preproduction_simulation,
)


@pytest.fixture
def test_vectors():
    vec_path = Path(__file__).resolve().parent.parent.parent / "shared" / "test_vectors" / "what_if_vectors.json"
    with open(vec_path, "r", encoding="utf-8") as f:
        return json.load(f)


def test_normalize_platform():
    assert normalize_platform("instagram_reels") == "instagram"
    assert normalize_platform("IG") == "instagram"
    assert normalize_platform("youtube_shorts") == "youtube"
    assert normalize_platform("yt") == "youtube"
    assert normalize_platform("tiktok") == "tiktok"
    assert normalize_platform("TT") == "tiktok"
    assert normalize_platform("facebook_reels") == "facebook"
    assert normalize_platform("fb") == "facebook"
    assert normalize_platform("") == "instagram"
    assert normalize_platform(None) == "instagram"


def test_what_if_simulator_requires_pools():
    forecast = MagicMock(spec=PredictionForecast)
    with pytest.raises(ValueError, match="base_pools"):
        WhatIfSimulator(base_forecast=forecast, base_pools=None)


def test_cross_environment_parity_against_vectors(test_vectors):
    base_data = test_vectors["baseline_case"]
    scenarios_data = test_vectors["scenarios"]

    base_pools = ComparablePoolsResult(
        own_post_views=base_data["own_post_views"],
        competitor_post_views=base_data["competitor_post_views"],
        own_match_tier="product_category+content_type",
        competitor_match_tier="product_category+content_type",
    )

    base_novelty = NoveltyScoreResult(
        novelty_score=base_data["novelty_result"]["novelty_score"],
        repetition_risk=base_data["novelty_result"]["repetition_risk"],
    )

    base_presenter = PresenterSignature(
        cluster_id=base_data["presenter_signature"]["cluster_id"],
        is_new_presenter=base_data["presenter_signature"]["is_new_presenter"],
        confidence_spread_multiplier=base_data["presenter_signature"]["confidence_spread_multiplier"],
    )

    base_forecast = PerformancePredictor.predict_performance(
        platform=base_data["platform"],
        own_post_views=base_pools.own_post_views,
        competitor_post_views=base_pools.competitor_post_views,
        novelty_result=base_novelty,
        presenter_signature=base_presenter,
        timing_score=base_data["timing_score"],
        qc_passed=True,
    )

    exp_base = base_data["expected_forecast"]
    assert base_forecast.p25_views == exp_base["p25"]
    assert base_forecast.p50_views == exp_base["p50"]
    assert base_forecast.p75_views == exp_base["p75"]
    assert base_forecast.confidence_score == exp_base["confidence_score"]
    assert base_forecast.benchmark_own == exp_base["benchmark_own"]
    assert base_forecast.benchmark_competitor == exp_base["benchmark_competitor"]

    simulator = WhatIfSimulator(base_forecast=base_forecast, base_pools=base_pools)

    # Scenario 1: Presenter Swap
    s1_spec = scenarios_data["presenter_swap_new_talent"]
    new_talent = PresenterSignature(
        cluster_id=s1_spec["new_presenter"]["cluster_id"],
        is_new_presenter=s1_spec["new_presenter"]["is_new_presenter"],
        confidence_spread_multiplier=s1_spec["new_presenter"]["confidence_spread_multiplier"],
    )
    s1_res = simulator.simulate_presenter_swap(new_presenter_signature=new_talent)
    assert s1_res.p25_views == s1_spec["expected_outcome"]["p25"]
    assert s1_res.p50_views == s1_spec["expected_outcome"]["p50"]
    assert s1_res.p75_views == s1_spec["expected_outcome"]["p75"]
    assert s1_res.delta_p50_pct == s1_spec["expected_outcome"]["delta_p50_pct"]
    assert s1_res.confidence_score == s1_spec["expected_outcome"]["confidence_score"]

    # Scenario 2: Hook Variant
    s2_spec = scenarios_data["hook_variant_fresh"]
    s2_res = simulator.simulate_hook_variant(
        target_novelty_risk=s2_spec["improved_novelty"]["repetition_risk"],
        target_novelty_score=s2_spec["improved_novelty"]["novelty_score"],
        presenter_signature=base_presenter,
    )
    assert s2_res.p25_views == s2_spec["expected_outcome"]["p25"]
    assert s2_res.p50_views == s2_spec["expected_outcome"]["p50"]
    assert s2_res.p75_views == s2_spec["expected_outcome"]["p75"]
    assert s2_res.delta_p50_pct == s2_spec["expected_outcome"]["delta_p50_pct"]
    assert s2_res.confidence_score == s2_spec["expected_outcome"]["confidence_score"]

    # Scenario 3: Timing Shift
    s3_spec = scenarios_data["timing_shift_peak"]
    s3_res = simulator.simulate_timing_shift(new_timing_score=s3_spec["new_timing_score"])
    assert s3_res.p25_views == s3_spec["expected_outcome"]["p25"]
    assert s3_res.p50_views == s3_spec["expected_outcome"]["p50"]
    assert s3_res.p75_views == s3_spec["expected_outcome"]["p75"]
    assert s3_res.delta_p50_pct == s3_spec["expected_outcome"]["delta_p50_pct"]
    assert s3_res.delta_p50_views == s3_spec["expected_outcome"]["delta_p50_views"]

    # Scenario 4: Platform Shift
    s4_spec = scenarios_data["platform_shift_tiktok"]
    s4_pools = ComparablePoolsResult(
        own_post_views=s4_spec["target_pools"]["own_post_views"],
        competitor_post_views=s4_spec["target_pools"]["competitor_post_views"],
        own_match_tier=s4_spec["target_pools"]["own_match_tier"],
        competitor_match_tier=s4_spec["target_pools"]["competitor_match_tier"],
    )
    s4_res = simulator.simulate_platform_shift(
        new_platform=s4_spec["target_platform"],
        target_pools=s4_pools,
        presenter_signature=base_presenter,
    )
    assert s4_res.p25_views == s4_spec["expected_outcome"]["p25"]
    assert s4_res.p50_views == s4_spec["expected_outcome"]["p50"]
    assert s4_res.p75_views == s4_spec["expected_outcome"]["p75"]
    assert s4_res.delta_p50_pct == s4_spec["expected_outcome"]["delta_p50_pct"]
    assert s4_res.delta_p50_views == s4_spec["expected_outcome"]["delta_p50_views"]

    # Scenario 5: Format Shift
    s5_spec = scenarios_data["format_shift_tutorial"]
    s5_pools = ComparablePoolsResult(
        own_post_views=s5_spec["target_pools"]["own_post_views"],
        competitor_post_views=s5_spec["target_pools"]["competitor_post_views"],
        own_match_tier=s5_spec["target_pools"]["own_match_tier"],
        competitor_match_tier=s5_spec["target_pools"]["competitor_match_tier"],
    )
    s5_res = simulator.simulate_format_shift(
        new_content_type=s5_spec["target_content_type"],
        target_pools=s5_pools,
        presenter_signature=base_presenter,
    )
    assert s5_res.p25_views == s5_spec["expected_outcome"]["p25"]
    assert s5_res.p50_views == s5_spec["expected_outcome"]["p50"]
    assert s5_res.p75_views == s5_spec["expected_outcome"]["p75"]
    assert s5_res.delta_p50_pct == s5_spec["expected_outcome"]["delta_p50_pct"]
    assert s5_res.delta_p50_views == s5_spec["expected_outcome"]["delta_p50_views"]

    # Scenario 6: Calibration Factor Scaling (Underprediction Uplift)
    s6_spec = scenarios_data["calibration_factor_underprediction"]
    s6_fc = PerformancePredictor.predict_performance(
        platform=base_data["platform"],
        own_post_views=base_pools.own_post_views,
        competitor_post_views=base_pools.competitor_post_views,
        novelty_result=base_novelty,
        presenter_signature=base_presenter,
        timing_score=base_data["timing_score"],
        calibration_factor=s6_spec["calibration_factor"],
        qc_passed=True,
    )
    assert s6_fc.p25_views == s6_spec["expected_outcome"]["p25"]
    assert s6_fc.p50_views == s6_spec["expected_outcome"]["p50"]
    assert s6_fc.p75_views == s6_spec["expected_outcome"]["p75"]

    # Scenario 7: Calibration Factor Scaling (Overprediction Discount)
    s7_spec = scenarios_data["calibration_factor_overprediction"]
    s7_fc = PerformancePredictor.predict_performance(
        platform=base_data["platform"],
        own_post_views=base_pools.own_post_views,
        competitor_post_views=base_pools.competitor_post_views,
        novelty_result=base_novelty,
        presenter_signature=base_presenter,
        timing_score=base_data["timing_score"],
        calibration_factor=s7_spec["calibration_factor"],
        qc_passed=True,
    )
    assert s7_fc.p25_views == s7_spec["expected_outcome"]["p25"]
    assert s7_fc.p50_views == s7_spec["expected_outcome"]["p50"]
    assert s7_fc.p75_views == s7_spec["expected_outcome"]["p75"]


def test_skewed_right_tail_pool_keeps_low_end_above_zero():
    skewed = [1000, 1200, 1500, 1800, 2000, 2200, 3000, 20000, 50000, 100000]
    fc = PerformancePredictor.predict_performance(
        platform="tiktok",
        own_post_views=skewed,
        competitor_post_views=[],
        novelty_result=NoveltyScoreResult(novelty_score=55.0, repetition_risk="MODERATE"),
        presenter_signature=PresenterSignature(
            cluster_id=None,
            is_new_presenter=True,
            confidence_spread_multiplier=1.45,
            narrative_note="New presenter",
        ),
        timing_score=1.0,
        calibration_factor=1.0,
        qc_passed=True,
        product_category="skincare",
    )
    assert fc.p25_views == 1204
    assert fc.p50_views == 1890
    assert fc.p75_views == 19703
    assert fc.p25_views > 0


def test_fetch_comparable_pools_cascades():
    mock_supabase = MagicMock()
    mock_builder = MagicMock()

    mock_supabase.table.return_value.select.return_value = mock_builder
    mock_builder.eq.return_value = mock_builder
    mock_builder.gt.return_value = mock_builder
    mock_builder.order.return_value = mock_builder
    mock_builder.limit.return_value = mock_builder
    
    tier1_resp = MagicMock(data=[{"views": 1000}, {"views": 2000}])
    tier2_resp = MagicMock(data=[
        {"views": 1000}, {"views": 2000}, {"views": 3000},
        {"views": 4000}, {"views": 5000}, {"views": 6000}
    ])
    own_platform_resp = MagicMock(data=[])
    comp_empty_1 = MagicMock(data=[])
    comp_empty_2 = MagicMock(data=[])
    comp_resp = MagicMock(data=[{"views": 5000}, {"views": 8000}, {"views": 12000}])
    competitors_scope_resp = MagicMock(data=[])

    mock_builder.execute.side_effect = [
        tier1_resp, tier2_resp, own_platform_resp,
        competitors_scope_resp,  # the competitor scope read before the competitor pool
        comp_empty_1, comp_empty_2, comp_resp,
    ]

    result = fetch_comparable_pools(
        platform="instagram_reels",
        product_category="skincare",
        content_type="product",
        db=mock_supabase,
    )

    assert len(result.own_post_views) == 6
    # Six real rows are below the shared minimum of 10; no fallback is used.
    assert result.own_match_tier == "insufficient"


def test_top_timing_windows_has_no_industry_defaults_with_a_thin_sample():
    mock_supabase = MagicMock()
    mock_table = MagicMock()
    mock_supabase.table.return_value = mock_table
    mock_table.select.return_value = mock_table
    mock_table.eq.return_value = mock_table
    mock_table.or_.return_value = mock_table
    mock_table.order.return_value = mock_table
    mock_table.limit.return_value = mock_table

    # Three rows: every bucket is below the 5-post minimum, so there is no
    # Thursday default window and no industry fallback.
    mock_table.execute.return_value = MagicMock(data=[
        {"posted_at": "2026-09-10T18:30:00Z", "likes": 260, "comments": 10, "shares": 5, "views": 5000},
        {"posted_at": "2026-09-17T18:45:00Z", "likes": 280, "comments": 12, "shares": 8, "views": 6000},
        {"posted_at": "2026-09-11T12:00:00Z", "likes": 40, "comments": 2, "shares": 0, "views": 2000},
    ])

    windows = get_top_timing_windows(platform="instagram_reels", content_type="product", top_n=3, db=mock_supabase)
    assert windows == []


def test_top_timing_windows_uses_a_real_bucket_with_five_posts():
    mock_supabase = MagicMock()
    mock_table = MagicMock()
    mock_supabase.table.return_value = mock_table
    mock_table.select.return_value = mock_table
    mock_table.eq.return_value = mock_table
    mock_table.or_.return_value = mock_table
    mock_table.order.return_value = mock_table
    mock_table.limit.return_value = mock_table

    mock_table.execute.side_effect = [
        MagicMock(data=[
            {"posted_at": "2026-09-10T18:30:00Z", "likes": 260, "comments": 10, "shares": 5, "views": 5000},
            {"posted_at": "2026-09-10T18:45:00Z", "likes": 280, "comments": 12, "shares": 8, "views": 6000},
            {"posted_at": "2026-09-10T18:15:00Z", "likes": 250, "comments": 10, "shares": 4, "views": 5500},
            {"posted_at": "2026-09-10T18:05:00Z", "likes": 240, "comments": 9, "shares": 3, "views": 5200},
            {"posted_at": "2026-09-10T18:55:00Z", "likes": 270, "comments": 11, "shares": 6, "views": 5800},
        ]),
        MagicMock(data=[]),
    ]

    windows = get_top_timing_windows(platform="instagram_reels", content_type="product", top_n=3, db=mock_supabase)
    assert len(windows) == 1
    assert windows[0]["bucket"] == "Thursday 18:00-19:00"
    assert windows[0]["sample_size"] == 5
    assert windows[0]["is_industry_baseline"] is False


def test_timing_bucket_parity_vectors():
    from pathlib import Path
    from prediction.timing import score_timing_buckets

    vectors_path = Path(__file__).resolve().parents[2] / "shared" / "test_vectors" / "what_if_vectors.json"
    vectors = json.loads(vectors_path.read_text(encoding="utf-8"))
    for case in vectors["timing_bucket_parity"]:
        actual = score_timing_buckets(case["buckets"], min_sample=case["min_sample"])
        assert len(actual) == len(case["expected"]), case["name"]
        for got, exp in zip(actual, case["expected"]):
            assert got["bucket"] == exp["bucket"], case["name"]
            assert got["sample_size"] == exp["sample_size"], case["name"]
            assert got["percentile_vs_other_buckets"] == exp["percentile_vs_other_buckets"], case["name"]
            assert got["timing_score"] == exp["timing_score"], case["name"]



def _real_pool_db(count: int = 10):
    rows = [
        {
            "id": f"post_{i}",
            "views": 20000 + i * 2000,
            "posted_at": f"2026-09-{10 + i:02d}T18:30:00Z",
            "content_type": "product",
            "product_category": "haircare",
        }
        for i in range(count)
    ]
    db = MagicMock()
    table = MagicMock()
    db.table.return_value = table
    table.select.return_value = table
    table.eq.return_value = table
    table.or_.return_value = table
    table.gt.return_value = table
    table.order.return_value = table
    table.limit.return_value = table
    table.execute.return_value = MagicMock(data=rows)
    return db


def test_preproduction_without_real_pool_is_insufficient():
    with patch("prediction.what_if.fetch_comparable_pools", return_value=ComparablePoolsResult()), \
         patch("prediction.what_if.get_timing_fit", return_value={"percentile_vs_other_buckets": None, "note": "not enough data"}):
        base_fc, base_pools = create_preproduction_baseline(
            platform="tiktok",
            content_type="tutorial",
            product_category="haircare",
            presenter_signature=PresenterSignature(cluster_id=None, is_new_presenter=False, confidence_spread_multiplier=1.0),
            target_datetime=datetime(2026, 9, 18, 19, 0),
            db=None,
        )
        assert base_fc.status == "insufficient_data"
        assert base_fc.p50_views is None
        assert base_fc.confidence_score is None
        assert "found 0 of 10" in base_fc.reason
        assert base_pools.own_post_views == []

        sim_dict = run_preproduction_simulation(
            platform="tiktok",
            content_type="tutorial",
            product_category="haircare",
            presenter_signature=PresenterSignature(cluster_id=None, is_new_presenter=False, confidence_spread_multiplier=1.0),
            target_datetime=datetime(2026, 9, 18, 19, 0),
            db=None,
        )
        assert sim_dict["baseline"]["status"] == "insufficient_data"
        assert sim_dict["baseline"]["p50"] is None
        assert sim_dict["scenarios"] == []


def test_preproduction_with_real_pool_scores():
    db = _real_pool_db(10)
    with patch("prediction.what_if.get_timing_fit", return_value={"percentile_vs_other_buckets": None, "note": "not enough data"}):
        base_fc, base_pools = create_preproduction_baseline(
            platform="tiktok",
            content_type="product",
            product_category="haircare",
            presenter_signature=PresenterSignature(cluster_id="talent_001", is_new_presenter=False, confidence_spread_multiplier=0.8),
            target_datetime=datetime(2026, 9, 18, 19, 0),
            db=db,
        )
        assert base_fc.status == "ok"
        assert base_fc.p50_views > 0
        assert len(base_pools.own_post_views) == 10

        sim_dict = run_preproduction_simulation(
            platform="tiktok",
            content_type="product",
            product_category="haircare",
            presenter_signature=PresenterSignature(cluster_id="talent_001", is_new_presenter=False, confidence_spread_multiplier=0.8),
            target_datetime=datetime(2026, 9, 18, 19, 0),
            db=db,
        )
        assert sim_dict["baseline"]["p50"] > 0
        assert sim_dict["baseline"]["status"] == "ok"
        assert len(sim_dict["scenarios"]) >= 2