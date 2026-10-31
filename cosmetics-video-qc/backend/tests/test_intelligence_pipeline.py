"""
tests/test_intelligence_pipeline.py — Unit & Integration Tests for Phase 7 & Phase 8
Master Spec v1 (§12, §13, §15)
"""
import uuid
from unittest.mock import MagicMock, patch

import pytest

from agents.classifier import classify
from agents.narrative_features import extract_narrative_features
from intelligence.facepp_client import FacePPClient
from intelligence.presenter import PresenterRegistry, _normalize_single_row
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


def test_facepp_client_detect_and_search_mock():
    client = FacePPClient(api_key="test_key", api_secret="test_secret")

    with patch("requests.post") as mock_post:
        # Mock detect response
        mock_detect_resp = MagicMock()
        mock_detect_resp.ok = True
        mock_detect_resp.json.return_value = {
            "faces": [{"face_token": "token_abc123"}]
        }

        # Mock search response
        mock_search_resp = MagicMock()
        mock_search_resp.ok = True
        mock_search_resp.json.return_value = {
            "results": [{"user_id": "user_xyz", "confidence": 85.5}],
            "thresholds": {"1e-3": 65.0, "1e-4": 74.0, "1e-5": 82.0}
        }

        mock_post.side_effect = [mock_detect_resp, mock_search_resp]

        with patch("pathlib.Path.exists", return_value=True), patch("builtins.open", MagicMock()):
            token = client.detect_face("dummy_frame.jpg")
            assert token == "token_abc123"

            user_id, conf, thresh = client.search_face(token, "faceset_token_123")
            assert user_id == "user_xyz"
            assert conf == 85.5
            assert thresh == 74.0
            assert conf >= thresh


def test_presenter_clustering_match_with_stats():
    client = FacePPClient(api_key="test_key", api_secret="test_secret")
    matched_id = str(uuid.uuid4())

    with patch.object(client, "is_configured", return_value=True), \
         patch.object(client, "detect_face", return_value="token_123"), \
         patch.object(client, "ensure_faceset", return_value="fs_token"), \
         patch.object(client, "search_face", return_value=(matched_id, 82.0, 74.0)):

        mock_db = MagicMock()
        mock_db.table().select().eq().execute.return_value.data = [{
            "id": matched_id,
            "cluster_label": "talent_main",
            "sample_count": 8,
            "avg_views": 42000,
            "median_views": 38000,
            "avg_engagement": 0.052,
        }]

        with patch("db.client.get_db", return_value=mock_db):
            sig = PresenterRegistry.match_or_register_presenter(
                keyframes=[{"path": "frame1.jpg"}],
                facepp_client=client
            )

            assert sig.cluster_id == matched_id
            assert sig.is_new_presenter is False
            assert sig.sample_size == 9
            assert sig.avg_views == 42000
            assert sig.median_views == 38000
            assert sig.confidence_spread_multiplier == 0.80


def test_presenter_single_row_response_normalizes_postgrest_variants():
    row = {"operation_key": "operation-1", "status": "completed"}
    assert _normalize_single_row(row) == row
    assert _normalize_single_row([row]) == row
    assert _normalize_single_row([]) is None
    assert _normalize_single_row(None) is None


def test_facepp_failures_do_not_log_provider_response_or_exception_text(tmp_path, caplog):
    image = tmp_path / "frame.jpg"
    image.write_bytes(b"image")
    client = FacePPClient(api_key="test-key", api_secret="test-secret")
    response = MagicMock(ok=False, status_code=400, text="face-token-sensitive-value\nforged-log")
    with patch("intelligence.facepp_client.requests.post", return_value=response):
        assert client.detect_face(image) is None
    assert "face-token-sensitive-value" not in caplog.text
    assert "forged-log" not in caplog.text


def test_presenter_missing_row_guard_fallback():
    client = FacePPClient(api_key="test_key", api_secret="test_secret")
    matched_id = str(uuid.uuid4())

    with patch.object(client, "is_configured", return_value=True), \
         patch.object(client, "detect_face", return_value="token_123"), \
         patch.object(client, "ensure_faceset", return_value="fs_token"), \
         patch.object(client, "search_face", return_value=(matched_id, 80.0, 74.0)):

        mock_db = MagicMock()
        # Row missing in database (empty list)
        mock_db.table().select().eq().execute.return_value.data = []

        with patch("db.client.get_db", return_value=mock_db):
            sig = PresenterRegistry.match_or_register_presenter(
                keyframes=[{"path": "frame1.jpg"}],
                facepp_client=client
            )

            # Cleanly falls back to cluster_id=None without throwing an exception
            assert sig.cluster_id is None
            assert sig.is_new_presenter is False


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
