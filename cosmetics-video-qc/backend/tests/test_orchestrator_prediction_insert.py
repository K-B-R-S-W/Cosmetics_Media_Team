from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from intelligence.presenter import PresenterSignature
from intelligence.similarity import NoveltyScoreResult
from worker.orchestrator import AnalysisOrchestrator, JobContext


def _make_pools():
    views = [10000 + i * 1000 for i in range(12)]
    return SimpleNamespace(
        own_post_views=views,
        competitor_post_views=[],
        own_match_tier="product_category+content_type",
        competitor_match_tier="no_data",
        matched_own_posts=[],
        matched_comp_posts=[],
    )


def test_orchestrator_returns_none_prediction_run_id_when_insert_rejected():
    db = MagicMock()

    def _table(name):
        tbl = MagicMock()
        if name == "prediction_runs":
            tbl.insert.return_value.execute.side_effect = RuntimeError(
                "duplicate key value violates unique constraint uq_prediction_runs_automated_job_id"
            )
        return tbl

    db.table.side_effect = _table

    ctx = JobContext(
        job_id="11111111-1111-4111-8111-111111111111",
        video_id="22222222-2222-4222-8222-222222222222",
        video_path="dummy.mp4",
        target_platforms=["instagram"],
    )
    artifacts = {
        "classification": {"content_type": "product", "product_category": "skincare"},
        "intelligence": {
            "novelty_result": NoveltyScoreResult(novelty_score=85.0, repetition_risk="LOW"),
            "presenter_signature": PresenterSignature(
                cluster_id=None,
                is_new_presenter=True,
                confidence_spread_multiplier=1.45,
                narrative_note="New presenter",
            ),
        },
        "findings": {"items": []},
    }

    orchestrator = AnalysisOrchestrator()
    with (
        patch("db.client.get_db", return_value=db),
        patch("worker.orchestrator.fetch_calibration_factor", return_value=1.0),
        patch("worker.orchestrator.fetch_comparable_pools", return_value=_make_pools()),
        patch("worker.orchestrator.get_timing_fit", return_value={"note": ""}),
        patch("worker.orchestrator.generate_prediction_narrative", return_value="Forecast."),
    ):
        result = orchestrator._run_prediction_engine(ctx, artifacts)

    assert result["prediction_run_id"] is None
    assert result["status"] == "ok"


def test_orchestrator_creates_three_platform_runs_with_canonical_names():
    inserted_runs = []
    inserted_features = []

    db = MagicMock()

    def _table(name):
        tbl = MagicMock()
        if name == "prediction_runs":
            tbl.insert.side_effect = lambda row: (inserted_runs.append(row), MagicMock())[1]
        elif name == "prediction_features":
            tbl.insert.side_effect = lambda rows: (inserted_features.append(rows), MagicMock())[1]
        return tbl

    db.table.side_effect = _table

    ctx = JobContext(
        job_id="11111111-1111-4111-8111-111111111111",
        video_id="22222222-2222-4222-8222-222222222222",
        video_path="dummy.mp4",
        target_platforms=["youtube"],
    )
    artifacts = {
        "classification": {"content_type": "product", "product_category": "skincare"},
        "intelligence": {
            "novelty_result": NoveltyScoreResult(novelty_score=85.0, repetition_risk="LOW"),
        },
        "preprocessor": {"keyframes": []},
        "findings": {"items": []},
    }

    presenter_sig = PresenterSignature(
        cluster_id=None,
        is_new_presenter=True,
        confidence_spread_multiplier=1.45,
        narrative_note="New presenter",
    )

    orchestrator = AnalysisOrchestrator()
    with (
        patch("db.client.get_db", return_value=db),
        patch("worker.orchestrator.PresenterRegistry.match_or_register_presenter", return_value=presenter_sig) as mock_pres,
        patch("worker.orchestrator.fetch_calibration_factor", return_value=1.0),
        patch("worker.orchestrator.fetch_comparable_pools", return_value=_make_pools()),
        patch("worker.orchestrator.get_timing_fit", return_value={"note": ""}),
        patch("worker.orchestrator.generate_prediction_narrative", return_value="Forecast."),
    ):
        result = orchestrator._run_prediction_engine(ctx, artifacts)

    assert mock_pres.call_count == 1
    assert set(artifacts["predictions"].keys()) == {"tiktok", "instagram", "facebook", "youtube"}
    assert result == artifacts["predictions"]["tiktok"]
    assert [row["platform"] for row in inserted_runs] == ["tiktok", "instagram", "facebook", "youtube"]
    assert all(row["run_type"] == "automated_post_qc" for row in inserted_runs)
    assert len(inserted_features) == 4


def test_orchestrator_isolates_insufficient_data_and_errors_per_platform():
    inserted_runs = []
    db = MagicMock()

    def _table(name):
        tbl = MagicMock()
        if name == "prediction_runs":
            tbl.insert.side_effect = lambda row: (inserted_runs.append(row), MagicMock())[1]
        return tbl

    db.table.side_effect = _table

    def _pools_for(*, platform, **_kwargs):
        if platform == "instagram":
            return SimpleNamespace(
                own_post_views=[1000, 2000],
                competitor_post_views=[3000],
                own_match_tier="insufficient",
                competitor_match_tier="insufficient",
                matched_own_posts=[],
                matched_comp_posts=[],
            )
        if platform == "facebook":
            raise RuntimeError("pool query timed out")
        return _make_pools()

    ctx = JobContext(
        job_id="11111111-1111-4111-8111-111111111111",
        video_id="22222222-2222-4222-8222-222222222222",
        video_path="dummy.mp4",
        target_platforms=["tiktok"],
    )
    artifacts = {
        "classification": {"content_type": "product", "product_category": "skincare"},
        "intelligence": {
            "novelty_result": NoveltyScoreResult(novelty_score=85.0, repetition_risk="LOW"),
            "presenter_signature": PresenterSignature(
                cluster_id=None,
                is_new_presenter=False,
                confidence_spread_multiplier=1.0,
                narrative_note="Voiceover",
            ),
        },
        "findings": {"items": []},
    }

    orchestrator = AnalysisOrchestrator()
    with (
        patch("db.client.get_db", return_value=db),
        patch("worker.orchestrator.fetch_calibration_factor", return_value=1.0),
        patch("worker.orchestrator.fetch_comparable_pools", side_effect=_pools_for),
        patch("worker.orchestrator.get_timing_fit", return_value={"note": ""}),
        patch("worker.orchestrator.generate_prediction_narrative", return_value="Forecast."),
    ):
        primary = orchestrator._run_prediction_engine(ctx, artifacts)

    assert primary["platform"] == "tiktok"
    assert primary["status"] == "ok"
    assert artifacts["predictions"]["instagram"]["status"] == "insufficient_data"
    assert artifacts["predictions"]["instagram"]["prediction_run_id"] is None
    assert artifacts["predictions"]["facebook"]["status"] == "error"
    assert artifacts["predictions"]["facebook"]["prediction_run_id"] is None
    assert artifacts["predictions"]["youtube"]["status"] == "ok"
    assert [row["platform"] for row in inserted_runs] == ["tiktok", "youtube"]


def test_orchestrator_youtube_insufficient_still_saves_other_three():
    inserted_runs = []
    db = MagicMock()

    def _table(name):
        tbl = MagicMock()
        if name == "prediction_runs":
            tbl.insert.side_effect = lambda row: (inserted_runs.append(row), MagicMock())[1]
        return tbl

    db.table.side_effect = _table

    def _pools_for(*, platform, **_kwargs):
        if platform == "youtube":
            return SimpleNamespace(
                own_post_views=[],
                competitor_post_views=[1000, 2000],
                own_match_tier="no_data",
                competitor_match_tier="insufficient",
                matched_own_posts=[],
                matched_comp_posts=[],
            )
        return _make_pools()

    ctx = JobContext(
        job_id="11111111-1111-4111-8111-111111111111",
        video_id="22222222-2222-4222-8222-222222222222",
        video_path="dummy.mp4",
        target_platforms=["tiktok", "instagram", "facebook", "youtube"],
    )
    artifacts = {
        "classification": {"content_type": "product", "product_category": "skincare"},
        "intelligence": {
            "novelty_result": NoveltyScoreResult(novelty_score=85.0, repetition_risk="LOW"),
            "presenter_signature": PresenterSignature(
                cluster_id=None,
                is_new_presenter=False,
                confidence_spread_multiplier=1.0,
                narrative_note="Voiceover",
            ),
        },
        "findings": {"items": []},
    }

    orchestrator = AnalysisOrchestrator()
    with (
        patch("db.client.get_db", return_value=db),
        patch("worker.orchestrator.fetch_calibration_factor", return_value=1.0),
        patch("worker.orchestrator.fetch_comparable_pools", side_effect=_pools_for),
        patch("worker.orchestrator.get_timing_fit", return_value={"note": ""}),
        patch("worker.orchestrator.generate_prediction_narrative", return_value="Forecast."),
    ):
        primary = orchestrator._run_prediction_engine(ctx, artifacts)

    assert primary["platform"] == "tiktok"
    assert artifacts["predictions"]["youtube"]["status"] == "insufficient_data"
    assert artifacts["predictions"]["youtube"]["prediction_run_id"] is None
    assert [row["platform"] for row in inserted_runs] == ["tiktok", "instagram", "facebook"]
