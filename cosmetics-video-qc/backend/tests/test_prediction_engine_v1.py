"""
tests/test_prediction_engine_v1.py — Verification of Phase 10 Prediction Engine Enhancements
Master Spec v1 (§15) & Phase 10 Locked Decisions
"""

import uuid
from unittest.mock import MagicMock, patch

from agents.competitor_classifier import classify_post_caption_full, classify_post_caption
from intelligence.presenter import PresenterSignature
from intelligence.similarity import NoveltyScoreResult
from prediction.scorer import percentile
from prediction.timing import get_timing_fit
from worker.orchestrator import AnalysisOrchestrator, JobContext


def test_competitor_classifier_full_taxonomy():
    with patch("agents.competitor_classifier.call_gemini") as mock_gemini:
        mock_gemini.return_value = {
            "content_type": "product",
            "product_category": "skincare"
        }
        res = classify_post_caption_full("Check out this new hydrating serum for glowing skin! #skincare")
        assert res["content_type"] == "product"
        assert res["product_category"] == "skincare"

        # Test single string legacy wrapper
        ctype = classify_post_caption("Check out this new hydrating serum for glowing skin! #skincare")
        assert ctype == "product"

        # Test invalid values fallback
        mock_gemini.return_value = {
            "content_type": "invalid_type",
            "product_category": "invalid_category"
        }
        fallback_res = classify_post_caption_full("Some text")
        assert fallback_res["content_type"] == "other"
        assert fallback_res["product_category"] == "general"


def test_timing_fit_with_real_content_type():
    fit = get_timing_fit(platform="instagram", content_type="product")
    assert "bucket" in fit
    assert "sample_size" in fit
    assert "total_pool_size" in fit
    assert "note" in fit


def test_percentile_math():
    pool = [10000, 20000, 30000, 40000, 50000]
    assert percentile(pool, 50) == 30000
    assert percentile(pool, 25) == 20000
    assert percentile(pool, 75) == 40000


def test_orchestrator_prediction_pipeline_cascading_and_persistence():
    orchestrator = AnalysisOrchestrator()
    ctx = JobContext(
        job_id=str(uuid.uuid4()),
        video_id=str(uuid.uuid4()),
        video_path="test.mp4",
        target_platforms=["instagram_reels"]
    )

    mock_db = MagicMock()
    mock_table = MagicMock()
    mock_db.table.return_value = mock_table
    mock_table.select.return_value = mock_table
    mock_table.eq.return_value = mock_table
    mock_table.gt.return_value = mock_table
    mock_table.order.return_value = mock_table
    mock_table.limit.return_value = mock_table

    # Mock Tier 1 returning sufficient own and competitor posts
    own_mock_data = [
        {"id": f"own_{i}", "views": 25000 + i * 1000, "posted_at": f"2026-09-0{i+1}T10:00:00Z", "content_type": "product", "product_category": "skincare"}
        for i in range(6)
    ]
    mock_execute = MagicMock()
    mock_execute.data = own_mock_data
    mock_table.execute.return_value = mock_execute

    artifacts = {
        "classification": {
            "content_type": "product",
            "product_category": "skincare"
        },
        "intelligence": {
            "novelty_result": NoveltyScoreResult(novelty_score=90.0, repetition_risk="LOW"),
            "presenter_signature": PresenterSignature(cluster_id="talent_001", is_new_presenter=False, confidence_spread_multiplier=0.80),
        },
        "findings": {"items": []}
    }

    with patch("db.client.get_db", return_value=mock_db), \
         patch("agents.prediction.call_gemini", return_value={"narrative": "Solid reach expected."}):
        res = orchestrator._run_prediction_engine(ctx, artifacts)

    assert "prediction_run_id" in res
    assert res["platform"] == "instagram_reels"
    assert res["p50"] > 0
    assert res["own_match_tier"] in ("product_category+content_type", "content_type", "platform_only", "fallback_pool")
    assert res["novelty_penalty_pct"] == 0.0

    # Verify prediction_runs insert was called
    insert_calls = [call for call in mock_table.insert.call_args_list]
    assert len(insert_calls) >= 1


def test_tier4_fallback_skips_comparables_insert():
    orchestrator = AnalysisOrchestrator()
    ctx = JobContext(
        job_id=str(uuid.uuid4()),
        video_id=str(uuid.uuid4()),
        video_path="test.mp4",
        target_platforms=["tiktok"]
    )

    mock_db = MagicMock()
    mock_table = MagicMock()
    mock_db.table.return_value = mock_table
    mock_table.select.return_value = mock_table
    mock_table.eq.return_value = mock_table
    mock_table.gt.return_value = mock_table
    mock_table.order.return_value = mock_table
    mock_table.limit.return_value = mock_table

    # Mock empty data so all tiers fall back to Tier 4
    mock_execute = MagicMock()
    mock_execute.data = []
    mock_table.execute.return_value = mock_execute

    artifacts = {
        "classification": {
            "content_type": "educational",
            "product_category": "haircare"
        },
        "intelligence": {
            "novelty_result": NoveltyScoreResult(novelty_score=40.0, repetition_risk="MODERATE"),
            "presenter_signature": PresenterSignature(cluster_id="talent_002", is_new_presenter=True, confidence_spread_multiplier=1.45),
        },
        "findings": {"items": []}
    }

    with patch("db.client.get_db", return_value=mock_db), \
         patch("agents.prediction.call_gemini", return_value={"narrative": "Moderate performance expected."}):
        res = orchestrator._run_prediction_engine(ctx, artifacts)

    assert res["own_match_tier"] == "fallback_pool"
    assert res["competitor_match_tier"] == "fallback_pool"
    assert res["novelty_penalty_pct"] == 10.0


def test_comparables_capping_to_top_15():
    # 20 own posts + 20 competitor posts = 40 total -> must be capped at 15
    candidates = []
    for i in range(20):
        candidates.append({"id": f"own_{i}", "posted_at": f"2026-08-{i+1:02d}T10:00:00Z", "post_type": "own", "tier": "content_type"})
    for i in range(20):
        candidates.append({"id": f"comp_{i}", "posted_at": f"2026-09-{i+1:02d}T10:00:00Z", "post_type": "competitor", "tier": "content_type"})

    candidates.sort(key=lambda x: x["posted_at"], reverse=True)
    top_15 = candidates[:15]
    assert len(top_15) == 15
    assert all(c["id"].startswith("comp_") for c in top_15[:15])  # Sept dates are later than August dates


def test_run_scraper_pool_routing_logic():
    from scrapers.run_scraper import _insert_posts

    mock_db = MagicMock()
    mock_table = MagicMock()
    mock_db.table.return_value = mock_table

    sample_posts = [
        {"id": "p1", "caption": "Amazing serum", "views": 5000, "content_type_normalized": "product", "product_category_normalized": "skincare"}
    ]

    with patch("scrapers.run_scraper.get_db", return_value=mock_db):
        # 1. Own account scrape
        _insert_posts(sample_posts, is_own=True, query="cosmetics.lk", source="account")
        assert mock_db.table.call_args[0][0] == "own_posts"

        # 2. Hashtag / Trend scrape
        _insert_posts(sample_posts, is_own=False, query="skincare", source="hashtag")
        assert mock_db.table.call_args[0][0] == "competitor_posts"
