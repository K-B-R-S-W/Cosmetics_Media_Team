"""
tests/test_intelligence_pipeline.py — Unit & Integration Tests for Phase 7 & Phase 8
Master Spec v1 (§12, §13, §15)
"""
import uuid
from unittest.mock import MagicMock, patch

import pytest

from agents.classifier import classify
from agents.narrative_features import extract_narrative_features
from intelligence.presenter import (
    NO_PRESENTER_NOTE,
    PresenterRegistry,
    _normalize_single_row,
)
from intelligence.similarity import (
    SimilarityEngine,
    calculate_cosine_similarity,
)


def test_cosine_similarity_math():
    v1 = [1.0, 0.0, 0.0]
    v2 = [1.0, 0.0, 0.0]
    assert calculate_cosine_similarity(v1, v2) == pytest.approx(1.0)

    v3 = [0.0, 1.0, 0.0]
    assert calculate_cosine_similarity(v1, v3) == pytest.approx(0.0)

    v4 = [0.5, 0.5, 0.0]
    sim = calculate_cosine_similarity(v1, v4)
    assert 0.70 <= sim <= 0.72

    assert calculate_cosine_similarity([], []) == 0.0
    assert calculate_cosine_similarity([1.0], [1.0, 2.0]) == 0.0


def test_novelty_score_calculation_fresh_content():
    candidate_features = {
        "product_category": "fragrance",
        "creative_format": "transformation",
        "hook_pattern": "curiosity_gap",
        "topic": "fragrance",
        "presenter_cluster_id": None,
    }
    candidate_vec = [1.0, 0.0, 0.0]

    historical_posts = [
        {
            "id": "post-1",
            "post_type": "own",
            "features": {
                "product_category": "skincare",
                "creative_format": "ugc_review",
                "hook_pattern": "problem_agitate_solution",
            },
            "caption": "Best serum for acne",
        }
    ]
    historical_embeddings = {
        "post-1": [0.0, 1.0, 0.0]  # orthogonal -> sem_sim = 0.0
    }

    res = SimilarityEngine.evaluate_novelty(
        candidate_features=candidate_features,
        candidate_embedding=candidate_vec,
        historical_posts=historical_posts,
        historical_embeddings=historical_embeddings,
    )

    assert res.novelty_score >= 90.0
    assert res.repetition_risk == "LOW"
    assert res.is_exact_duplicate is False


def test_novelty_score_calculation_repetitive_content():
    candidate_features = {
        "product_category": "skincare",
        "creative_format": "ugc_review",
        "hook_pattern": "problem_agitate_solution",
        "topic": "skincare",
        "presenter_cluster_id": "talent_123",
    }
    candidate_vec = [0.95, 0.05, 0.0]

    historical_posts = [
        {
            "id": "post-100",
            "post_type": "own",
            "features": {
                "product_category": "skincare",
                "creative_format": "ugc_review",
                "hook_pattern": "problem_agitate_solution",
            },
            "presenter_cluster_id": "talent_123",
            "caption": "Skincare review for glowing skin",
        }
    ]
    historical_embeddings = {
        "post-100": [0.92, 0.08, 0.0]  # high similarity ~0.99
    }

    res = SimilarityEngine.evaluate_novelty(
        candidate_features=candidate_features,
        candidate_embedding=candidate_vec,
        historical_posts=historical_posts,
        historical_embeddings=historical_embeddings,
    )

    assert res.novelty_score <= 30.0
    assert res.repetition_risk == "HIGH"
    assert len(res.risk_factors) > 0


def test_exact_duplicate_by_sha256():
    candidate_features = {"product_category": "makeup"}
    with patch.object(SimilarityEngine, "check_duplicate_in_db", return_value=(True, "video-prior-uuid", "analyzed_video")):
        res = SimilarityEngine.evaluate_novelty(
            candidate_features=candidate_features,
            sha256_hash="fake_hash_123"
        )
        assert res.is_exact_duplicate is True
        assert res.novelty_score == 0.0
        assert res.repetition_risk == "HIGH"
        assert res.closest_post_id == "video-prior-uuid"


def test_classifier_extended_fields_parsing():
    mock_llm_output = {
        "content_type": "product",
        "product_category": "skincare",
        "creative_format": "tutorial",
        "confidence": 0.92,
        "reasoning": "Product focused tutorial video.",
    }

    with patch("agents.classifier.call_gemini", return_value=mock_llm_output):
        res = classify(keyframes=[], transcript="Apply moisturizer every morning.")
        assert res["content_type"] == "product"
        assert res["product_category"] == "skincare"
        assert res["creative_format"] == "tutorial"
        assert res["confidence"] == 0.92
        assert res["needs_manual_review"] is False


def test_narrative_features_extraction():
    mock_llm_output = {
        "hook_pattern": "curiosity_gap",
        "hook_summary": "Reveals one secret trick for instant glow",
        "cta_type": "link_in_bio",
        "cta_text": "Click the link in our bio for 20% off",
        "confidence": 0.88,
    }

    with patch("agents.narrative_features.call_gemini", return_value=mock_llm_output):
        res = extract_narrative_features(keyframes=[], transcript="Stop using cleanser wrong...")
        assert res["hook_pattern"] == "curiosity_gap"
        assert res["cta_type"] == "link_in_bio"
        assert "link in our bio" in res["cta_text"]


def test_presenter_registry_returns_the_neutral_signature_without_a_provider():
    """Face++ is gone: identification returns exactly the old "unconfigured" answer.

    The idempotency lookup still runs (a real db handle is passed here), so this also
    proves the neutral path is reached after a first-time lookup, not instead of it.
    """
    db = MagicMock()
    db.table().select().eq().maybe_single().execute.return_value = None

    sig = PresenterRegistry.match_or_register_presenter(
        keyframes=[{"path": "frame1.jpg"}],
        idempotency_key="job-no-provider",
        db=db,
    )

    assert sig.cluster_id is None
    assert sig.is_new_presenter is False
    assert sig.sample_size == 0
    assert sig.confidence_spread_multiplier == 1.0
    assert sig.narrative_note == NO_PRESENTER_NOTE


def test_presenter_single_row_response_normalizes_postgrest_variants():
    row = {"operation_key": "operation-1", "status": "completed"}
    assert _normalize_single_row(row) == row
    assert _normalize_single_row([row]) == row
    assert _normalize_single_row([]) is None
    assert _normalize_single_row(None) is None


def test_presenter_null_mapping_helper():
    valid_uuid = str(uuid.uuid4())
    sentinel_str = "no_presenter"

    def map_cluster_uuid(raw_id: str | None) -> str | None:
        if not raw_id:
            return None
        try:
            uuid.UUID(str(raw_id))
            return str(raw_id)
        except (ValueError, TypeError):
            return None

    assert map_cluster_uuid(valid_uuid) == valid_uuid
    assert map_cluster_uuid(sentinel_str) is None
    assert map_cluster_uuid(None) is None
