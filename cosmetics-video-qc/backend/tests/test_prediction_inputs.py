"""
tests/test_prediction_inputs.py — Verification of Mandatory Novelty & Presenter Inputs
Master Spec v1 (§10, §12, §13, §15)
"""
import pytest

from intelligence.presenter import PresenterSignature
from intelligence.similarity import NoveltyScoreResult
from prediction.scorer import PerformancePredictor


def test_prediction_requires_mandatory_inputs():
    with pytest.raises(ValueError, match="requires both novelty_result and presenter_signature"):
        PerformancePredictor.predict_performance(
            platform="tiktok",
            own_post_views=[10000, 20000, 30000],
            competitor_post_views=[],
            novelty_result=None,
            presenter_signature=None,
            qc_passed=True
        )


def test_novelty_penalty_reduces_forecast():
    presenter = PresenterSignature(cluster_id="c1", is_new_presenter=False)
    views_pool = [20000, 25000, 30000, 35000, 40000, 45000, 50000, 55000, 60000, 65000]

    # Clean / Fresh content
    fresh_novelty = NoveltyScoreResult(novelty_score=92.0, repetition_risk="LOW")
    fresh_pred = PerformancePredictor.predict_performance(
        platform="tiktok",
        own_post_views=views_pool,
        competitor_post_views=[],
        novelty_result=fresh_novelty,
        presenter_signature=presenter,
        qc_passed=True
    )

    # Repetitive content (penalty applied)
    repetitive_novelty = NoveltyScoreResult(novelty_score=25.0, repetition_risk="HIGH")
    repetitive_pred = PerformancePredictor.predict_performance(
        platform="tiktok",
        own_post_views=views_pool,
        competitor_post_views=[],
        novelty_result=repetitive_novelty,
        presenter_signature=presenter,
        qc_passed=True
    )

    assert repetitive_pred.p50_views < fresh_pred.p50_views
    assert repetitive_pred.novelty_penalty_pct > 0
    assert "repetition risk" in repetitive_pred.key_negative_signals[0].lower()


def test_new_presenter_expands_uncertainty():
    fresh_novelty = NoveltyScoreResult(novelty_score=90.0, repetition_risk="LOW")
    views_pool = [20000, 25000, 30000, 35000, 40000, 45000, 50000, 55000, 60000, 65000]

    known_presenter = PresenterSignature(cluster_id="proven_host", is_new_presenter=False, confidence_spread_multiplier=0.8)
    new_presenter = PresenterSignature(cluster_id="new_host", is_new_presenter=True, confidence_spread_multiplier=1.45)

    known_pred = PerformancePredictor.predict_performance(
        platform="tiktok",
        own_post_views=views_pool,
        competitor_post_views=[],
        novelty_result=fresh_novelty,
        presenter_signature=known_presenter,
        qc_passed=True
    )

    new_pred = PerformancePredictor.predict_performance(
        platform="tiktok",
        own_post_views=views_pool,
        competitor_post_views=[],
        novelty_result=fresh_novelty,
        presenter_signature=new_presenter,
        qc_passed=True
    )

    # New presenter should have wider range and lower confidence score
    assert new_pred.confidence_range_width > known_pred.confidence_range_width
    assert new_pred.confidence_score < known_pred.confidence_score
