"""P21: an API failure is never a label, and quota stops the batch.

Every Gemini call here is mocked; no network, database or media is used.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from agents.base import QuotaExhausted, call_gemini
from agents.competitor_classifier import classify_post_caption, classify_post_caption_full
from config.api_keys import GEMINI_KEY

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "reclassify_other_posts.py"


@pytest.fixture(autouse=True)
def _video_key(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY_VIDEO", "test-key")
    GEMINI_KEY.reload_key()
    yield
    GEMINI_KEY.reload_key()


def _script_module():
    spec = importlib.util.spec_from_file_location("reclassify_other_posts_p21", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_a_generic_api_failure_returns_none_not_other():
    error = {}
    with patch(
        "agents.competitor_classifier.call_gemini",
        side_effect=RuntimeError("network down"),
    ):
        assert classify_post_caption_full("a serum", error_out=error) is None

    assert error["error"] == "RuntimeError"
    assert classify_post_caption("a serum") is None


def test_an_invalid_shape_is_unclassified_not_other():
    error = {}
    with patch("agents.competitor_classifier.call_gemini", return_value=["not", "a", "dict"]):
        assert classify_post_caption_full("a serum", error_out=error) is None

    assert error["error"] == "InvalidShape"


def test_a_successful_answer_still_maps_to_the_taxonomy():
    with patch(
        "agents.competitor_classifier.call_gemini",
        return_value={"content_type": "product", "product_category": "skincare"},
    ):
        assert classify_post_caption_full("a serum") == {
            "content_type": "product", "product_category": "skincare",
        }


def test_an_empty_caption_makes_no_call_and_stays_neutral():
    with patch("agents.competitor_classifier.call_gemini") as gemini:
        result = classify_post_caption_full("   ")

    gemini.assert_not_called()
    assert result == {"content_type": "other", "product_category": "general"}


def test_quota_exhausted_is_re_raised_by_the_classifier():
    with patch(
        "agents.competitor_classifier.call_gemini",
        side_effect=QuotaExhausted("gemini-3.7-flash", 402),
    ):
        with pytest.raises(QuotaExhausted):
            classify_post_caption_full("a serum")


def _patched_client():
    return patch("agents.base.genai.Client")


def test_a_402_is_not_retried_and_raises_quota_exhausted():
    with _patched_client() as mock_client_cls, patch("agents.base.time.sleep") as sleep:
        client = MagicMock()
        client.models.generate_content.side_effect = Exception(
            "402 RESOURCE_EXHAUSTED: Your prepayment credits are depleted."
        )
        mock_client_cls.return_value = client

        with pytest.raises(QuotaExhausted, match="capacity exhausted"):
            call_gemini("prompt")

    assert client.models.generate_content.call_count == 1
    sleep.assert_not_called()


def test_a_429_resource_exhausted_is_quota_exhausted_and_keeps_old_catchers():
    from agents.base import GeminiExhaustedError

    with _patched_client() as mock_client_cls, patch("agents.base.time.sleep"):
        client = MagicMock()
        client.models.generate_content.side_effect = Exception(
            "429 RESOURCE_EXHAUSTED: quota exceeded"
        )
        mock_client_cls.return_value = client

        with pytest.raises(GeminiExhaustedError, match="capacity exhausted"):
            call_gemini("prompt")


def test_ingest_leaves_content_type_null_when_the_call_fails():
    from competitors.ingest_competitor import _classify_posts

    posts = [{"caption": "a serum"}]
    with patch(
        "agents.competitor_classifier.classify_post_caption_full",
        return_value=None,
    ):
        _classify_posts(posts)

    assert posts[0]["content_type"] is None
    assert posts[0]["product_category"] is None


def test_process_rows_counts_only_successes_and_breaks_down_errors():
    module = _script_module()
    rows = [{"id": "a", "caption": "x"}, {"id": "b", "caption": "y"}, {"id": "c", "caption": "z"}]
    written = []

    def classify(caption, usage_out=None, error_out=None):
        if caption == "y":
            error_out["error"] = "RuntimeError"
            return None
        return {"content_type": "product", "product_category": "skincare"}

    stats, _ = module.process_rows(
        rows, classify=classify, update=lambda pid, res: written.append(pid),
        model="gemini-3.7-flash", budget_usd=10.0,
    )

    assert stats["updated"] == 2
    assert stats["failed"] == 1
    assert stats["errors"]["RuntimeError"] == 1
    assert written == ["a", "c"]


def test_process_rows_stops_at_once_on_quota_exhausted():
    module = _script_module()
    rows = [{"id": "a", "caption": "x"}, {"id": "b", "caption": "y"}, {"id": "c", "caption": "z"}]
    seen = []

    def classify(caption, usage_out=None, error_out=None):
        seen.append(caption)
        if caption == "y":
            raise QuotaExhausted("gemini-3.7-flash", 402)
        return {"content_type": "product", "product_category": "skincare"}

    stats, _ = module.process_rows(
        rows, classify=classify, update=lambda pid, res: None,
        model="gemini-3.7-flash", budget_usd=10.0,
    )

    assert seen == ["x", "y"]
    assert stats["quota_exhausted"] is True
    assert stats["updated"] == 1


def test_process_rows_honours_the_budget():
    module = _script_module()
    rows = [{"id": "a", "caption": "x"}, {"id": "b", "caption": "y"}]

    def classify(caption, usage_out=None, error_out=None):
        usage_out["input_tokens"] = usage_out.get("input_tokens", 0) + 100_000
        return {"content_type": "product", "product_category": "skincare"}

    stats, _ = module.process_rows(
        rows, classify=classify, update=lambda pid, res: None,
        model="gemini-3.7-flash", budget_usd=0.001,
    )

    assert stats["stopped_at_cap"] is True
    assert stats["processed"] == 1
