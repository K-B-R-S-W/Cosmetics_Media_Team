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
