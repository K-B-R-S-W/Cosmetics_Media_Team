"""RUN 5b / Step 2: the narrative is deterministic. No model is called.

The LLM narrative cost $0.024 and ~16 s, then was rejected by the post-check
whenever the model added a figure (it said 1,843 while the forecast said 1,437),
so the fallback was used anyway. The model call is gone; the same fields are filled
from structured facts.
"""

from __future__ import annotations

import inspect
from pathlib import Path

import agents.prediction as prediction_mod
from agents.prediction import build_prediction_narrative, generate_prediction_narrative

BACKEND = Path(__file__).resolve().parents[1]

FORECAST = {"p25": 1100, "p50": 1437, "p75": 1900}
TIMING = {"note": "Timing fit: 78th percentile based on 7 historical posts in this window."}
OWN = {
    "sufficient": True, "summary": "own", "predicted_views_p25": 1100,
    "predicted_views_p75": 1900, "pool_size": 12,
}
COMPETITOR = {
    "sufficient": True, "summary": "comp", "predicted_views_p25": 900,
    "predicted_views_p75": 2000, "top_post_views": 5000, "pool_size": 20,
}


def test_no_model_is_called(monkeypatch):
    """If anything tries to reach Gemini, this test fails."""
    def boom(*_args, **_kwargs):
        raise AssertionError("the narrative must not call a model")

    monkeypatch.setattr(prediction_mod, "call_gemini", boom, raising=False)
    text = generate_prediction_narrative(
        content_type="product", platform="instagram",
        own_summary=OWN, competitor_summary=COMPETITOR,
        timing_fit=TIMING, forecast=FORECAST,
    )
    assert text


def test_the_median_comes_from_the_structured_forecast():
    text = build_prediction_narrative(
        "product", "instagram", OWN, COMPETITOR, TIMING, forecast=FORECAST
    )
    assert "1,437" in text
    assert "1,100" in text and "1,900" in text


def test_no_invented_number_appears():
    text = build_prediction_narrative(
        "product", "instagram", OWN, COMPETITOR, TIMING, forecast=FORECAST
    )
    assert "1,843" not in text
    assert "1,840" not in text


def test_the_measured_window_is_reported_verbatim():
    text = build_prediction_narrative(
        "product", "instagram", OWN, COMPETITOR, TIMING, forecast=FORECAST
    )
    assert TIMING["note"] in text


def test_no_measured_window_says_so_instead_of_inventing_a_slot():
    text = build_prediction_narrative(
        "product", "instagram", OWN, COMPETITOR, {"note": ""}, forecast=FORECAST
    )
    assert "no measurable posting window" in text
    for weekday in ("Sunday", "Thursday", "Monday"):
        assert weekday not in text


def test_without_a_forecast_the_own_pool_range_is_used():
    text = build_prediction_narrative(
        "product", "instagram", OWN, COMPETITOR, TIMING, forecast=None
    )
    assert "1,100" in text and "1,900" in text


def test_insufficient_pools_state_insufficient_rather_than_a_number():
    text = build_prediction_narrative(
        "product", "instagram",
        {"sufficient": False, "summary": "needs more posts"},
        {"sufficient": False, "summary": "needs more posts"},
        TIMING, forecast=None,
    )
    assert "needs more posts" in text


def test_the_markdown_is_renderable():
    text = build_prediction_narrative(
        "product", "instagram", OWN, COMPETITOR, TIMING, forecast=FORECAST
    )
    assert text.startswith("**Prediction summary")
    assert text.count("\n") >= 2
    assert "\\n" not in text, "a literal backslash-n must not leak into the panel"


def test_the_removed_prompt_and_helpers_are_gone():
    assert not (BACKEND / "prompts" / "prediction_narrative_prompt.txt").exists()
    for name in ("_narrative_violations", "_strip_heading", "_authoritative_facts",
                 "_PROMPT_TEMPLATE", "_build_fallback_narrative"):
        assert not hasattr(prediction_mod, name), f"{name} is dead code and must be gone"


def test_the_module_no_longer_imports_a_model_client():
    source = inspect.getsource(prediction_mod)
    assert "call_gemini" not in source
    assert "PROMPT_PATH" not in source


def test_the_public_signature_is_unchanged_for_callers():
    params = list(inspect.signature(generate_prediction_narrative).parameters)
    assert params == [
        "content_type", "platform", "own_summary", "competitor_summary",
        "timing_fit", "judge_findings", "forecast",
    ]
