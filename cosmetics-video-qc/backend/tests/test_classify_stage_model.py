"""P18 STEP 5a: the caption classifier gets its own model stage.

Every Gemini call here is mocked; no network, database or media is used.
"""

from __future__ import annotations

from unittest.mock import MagicMock, patch

from agents.base import DEFAULT_MODEL, resolve_model
from agents.competitor_classifier import classify_post_caption_full


def test_classify_defaults_to_flash_without_touching_the_video_model(monkeypatch):
    monkeypatch.delenv("GEMINI_MODEL_CLASSIFY", raising=False)
    monkeypatch.setenv("GEMINI_MODEL", "gemini-3.1-pro-preview")

    assert resolve_model("classify") == "gemini-3.7-flash"
    assert resolve_model("vision") == "gemini-3.1-pro-preview"
    assert resolve_model(None) == "gemini-3.1-pro-preview"


def test_the_classify_override_wins(monkeypatch):
    monkeypatch.setenv("GEMINI_MODEL_CLASSIFY", "gemini-test")
    assert resolve_model("classify") == "gemini-test"


def test_without_any_env_the_video_stages_keep_the_built_in_default(monkeypatch):
    monkeypatch.delenv("GEMINI_MODEL_CLASSIFY", raising=False)
    monkeypatch.delenv("GEMINI_MODEL", raising=False)
    assert resolve_model("classify") == "gemini-3.7-flash"
    assert resolve_model("vision") == DEFAULT_MODEL


def test_the_classifier_call_names_the_stage():
    with patch(
        "agents.competitor_classifier.call_gemini",
        return_value={"content_type": "product", "product_category": "skincare"},
    ) as gemini:
        result = classify_post_caption_full("New serum")

    assert result == {"content_type": "product", "product_category": "skincare"}
    assert gemini.call_args.kwargs["stage"] == "classify"


def test_flash_has_a_real_price_so_the_ledger_is_not_zero():
    from worker.cost_router import CostRouter, has_price

    assert has_price("gemini-3.7-flash")
    # $0.10 input + $0.40 output per 1M tokens.
    assert CostRouter(persist=False).calculate_cost(
        "gemini", "gemini-3.7-flash", 1_000_000, 1_000_000,
    ) == 0.5


def test_the_usage_row_names_the_classify_model(monkeypatch):
    seen = {}

    def fake_resolve(stage=None):
        seen["stage"] = stage
        return "gemini-3.7-flash"

    db = MagicMock()
    monkeypatch.setattr("agents.base.resolve_model", fake_resolve)
    monkeypatch.setattr("competitors.ingest_competitor.get_db", lambda: db)

    from competitors.ingest_competitor import _record_classifier_usage

    _record_classifier_usage({"total_tokens": 10, "input_tokens": 5, "output_tokens": 5})

    assert seen["stage"] == "classify"
    payload = db.table.return_value.insert.call_args.args[0]
    assert payload["model"] == "gemini-3.7-flash"
    assert payload["stage"] == "competitor_classify"
