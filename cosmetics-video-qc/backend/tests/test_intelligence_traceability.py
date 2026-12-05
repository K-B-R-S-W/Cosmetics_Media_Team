from __future__ import annotations

import logging
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from agents import base
from worker.cost_router import CostRouter
from worker.orchestrator import AnalysisOrchestrator, JobContext, _stage_failure_message
from worker.stage_runner import StageRunner


def _ctx() -> JobContext:
    return JobContext(
        job_id="job-intel-trace",
        video_id="video-intel-trace",
        video_path="missing.mp4",
        target_platforms=["tiktok"],
    )


def test_intelligence_substeps_log_info_with_seconds(caplog):
    orch = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    artifacts = {
        "preprocessor": {"keyframes": []},
        "audio": {"transcript": "hello world"},
        "classification": {"content_type": "product", "product_category": "skincare", "creative_format": "ugc"},
    }
    fake_sig = SimpleNamespace(
        cluster_id="00000000-0000-0000-0000-000000000001",
        is_new_presenter=True,
        confidence_spread_multiplier=1.0,
    )
    fake_novelty = SimpleNamespace(novelty_score=80.0, repetition_risk="LOW")

    with caplog.at_level(logging.INFO, logger="worker.orchestrator"), \
         patch("worker.orchestrator.PresenterRegistry.match_or_register_presenter", return_value=fake_sig), \
         patch("worker.orchestrator.extract_narrative_features", return_value={"hook_pattern": "direct", "hook_summary": "test"}), \
         patch("worker.orchestrator.call_gemini_embedding", return_value=[0.1] * 8), \
         patch("worker.orchestrator.SimilarityEngine.evaluate_novelty", return_value=fake_novelty), \
         patch("db.client.get_db", side_effect=RuntimeError("no db")):
        out = orch._run_intelligence_layer(_ctx(), artifacts)

    assert out["novelty_score"] == 80.0
    messages = [r.getMessage() for r in caplog.records if r.levelno == logging.INFO]
    for step in ("presenter", "narrative extraction", "embedding", "historical query", "novelty", "persist"):
        assert any(f"Intelligence sub-step {step}:" in m and "s" in m for m in messages), (step, messages)


def test_intelligence_exception_logs_traceback_and_includes_class_in_warning(caplog):
    orch = AnalysisOrchestrator(cost_router=CostRouter(persist=False))
    artifacts = {"preprocessor": {"keyframes": []}, "audio": {"transcript": ""}, "classification": {}}

    with caplog.at_level(logging.ERROR), \
         patch("worker.orchestrator.PresenterRegistry.match_or_register_presenter", side_effect=RuntimeError("presenter boom")):
        res = StageRunner.run_stage("intelligence", orch._run_intelligence_layer, _ctx(), artifacts)

    assert res.success is False
    assert res.error_message == "RuntimeError: presenter boom"
    warning_msg = _stage_failure_message("Competitive context could not be built", res.error_message)
    assert warning_msg == "Competitive context could not be built: RuntimeError: presenter boom"
    assert any(r.exc_info is not None for r in caplog.records)


def test_call_gemini_logs_stage_and_attempt_on_429_rate_limit(caplog):
    class Fake429(Exception):
        status_code = 429

    fake_client = SimpleNamespace(
        models=SimpleNamespace(generate_content=lambda **_kw: (_ for _ in ()).throw(Fake429("429 rate limit")))
    )
    with caplog.at_level(logging.WARNING, logger="agents.base"), \
         patch.object(base.GEMINI_KEY, "get_key", return_value="fake-key"), \
         patch.object(base.GEMINI_KEY, "mark_rate_limited"), \
         patch("agents.base._gemini_client", return_value=fake_client), \
         patch("agents.base._sleep"):
        with pytest.raises(base.GeminiExhaustedError):
            base.call_gemini("hi", stage="narrative")

    warn_messages = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert any("stage=narrative" in m and "attempt=1/" in m for m in warn_messages), warn_messages
