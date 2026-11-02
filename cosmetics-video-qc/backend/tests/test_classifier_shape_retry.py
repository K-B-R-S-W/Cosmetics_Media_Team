"""P3.3 B2: the classifier retries once on an invalid response shape.

Every Gemini call here is mocked; no network, database or media is used.
"""

from __future__ import annotations

import logging
from unittest.mock import patch

import pytest

from agents.classifier import INVALID_SHAPE_WARNING, RAW_RESPONSE_LOG_CHARS, classify

VALID = {
    "content_type": "trend",
    "product_category": "skincare",
    "creative_format": "tutorial",
    "confidence": 0.82,
    "reasoning": "Product-focused tutorial.",
}
# A valid JSON answer with a shape the classifier cannot use (a list, not an object).
INVALID = ["content_type", "product"]


def test_invalid_then_valid_retries_once_and_returns_a_valid_result():
    with patch("agents.classifier.call_gemini", side_effect=[INVALID, VALID]) as gemini:
        result = classify([], "probe transcript")

    assert gemini.call_count == 2
    assert result["content_type"] == "trend"
    assert result["confidence"] == 0.82
    assert result["warnings"] == []
    assert result["degraded"] is False


def test_invalid_twice_warns_and_degrades():
    with patch("agents.classifier.call_gemini", side_effect=[INVALID, INVALID]) as gemini:
        result = classify([], "probe transcript")

    assert gemini.call_count == 2
    assert result["warnings"] == [INVALID_SHAPE_WARNING]
    assert result["degraded"] is True
    assert result["needs_manual_review"] is True
    assert result["confidence"] is None


def test_an_error_is_not_retried():
    with patch("agents.classifier.call_gemini", side_effect=RuntimeError("boom")) as gemini:
        with pytest.raises(RuntimeError):
            classify([], "probe transcript")

    assert gemini.call_count == 1


def test_the_invalid_shape_log_keeps_the_type_and_only_the_first_200_characters(caplog):
    long_invalid = {"unexpected": "x" * 500}

    with patch("agents.classifier.call_gemini", side_effect=[long_invalid, long_invalid]):
        with caplog.at_level(logging.WARNING, logger="agents.classifier"):
            classify([], "probe transcript")

    message = " ".join(record.getMessage() for record in caplog.records)
    assert "json_type=object" in message
    assert "x" * 100 in message
    assert "x" * 300 not in message
    assert len(str(long_invalid)[:RAW_RESPONSE_LOG_CHARS]) < len(str(long_invalid))
