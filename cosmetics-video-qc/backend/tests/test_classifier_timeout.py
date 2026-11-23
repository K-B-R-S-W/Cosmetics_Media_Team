"""RUN 11 / F-16: the classifier timeout must be a real, respected setting.

backend/.env.example documented GEMINI_CLASSIFIER_TIMEOUT_MS, but grep found NO reader:
agents/competitor_classifier.py (the file the brief named) does not exist, and
agents/classifier.py never passed a timeout. call_gemini() has accepted timeout_ms all
along, so the fix is to wire it and make an empty string mean the default.

PERSON_MATCH_MIN and S3_ENDPOINT_URL_IAM have no reader either and are removed from
the example in the same commit (the presenter path does not match at all yet).
"""

from __future__ import annotations

import importlib
import os
from pathlib import Path
from unittest.mock import patch

import pytest

REPO = Path(__file__).resolve().parents[2]
ENV_EXAMPLE = REPO / "backend" / ".env.example"


def _reload_classifier():
    import agents.classifier as classifier
    return importlib.reload(classifier)


def test_the_default_is_20000_ms(monkeypatch):
    monkeypatch.delenv("GEMINI_CLASSIFIER_TIMEOUT_MS", raising=False)
    classifier = _reload_classifier()
    assert classifier.classifier_timeout_ms() == 20000


def test_an_explicit_value_is_honoured(monkeypatch):
    monkeypatch.setenv("GEMINI_CLASSIFIER_TIMEOUT_MS", "45000")
    classifier = _reload_classifier()
    assert classifier.classifier_timeout_ms() == 45000


def test_an_empty_string_means_the_default(monkeypatch):
    """A blank line in .env must not become 0 (which call_gemini would treat as a
    zero-millisecond timeout)."""
    monkeypatch.setenv("GEMINI_CLASSIFIER_TIMEOUT_MS", "")
    classifier = _reload_classifier()
    assert classifier.classifier_timeout_ms() == 20000


def test_a_bad_value_means_the_default(monkeypatch):
    monkeypatch.setenv("GEMINI_CLASSIFIER_TIMEOUT_MS", "not-a-number")
    classifier = _reload_classifier()
    assert classifier.classifier_timeout_ms() == 20000


def test_the_classifier_passes_the_timeout_to_call_gemini(monkeypatch):
    monkeypatch.setenv("GEMINI_CLASSIFIER_TIMEOUT_MS", "33000")
    classifier = _reload_classifier()
    calls = []

    def fake_call_gemini(prompt, **kwargs):
        calls.append(kwargs)
        return {"content_type": "product", "confidence": 0.9}

    with patch("agents.classifier.call_gemini", side_effect=fake_call_gemini):
        classifier.classify([], "a transcript")

    assert calls, "the classifier must call Gemini"
    assert calls[0].get("timeout_ms") == 33000


def test_the_env_example_documents_it_with_the_real_default():
    text = ENV_EXAMPLE.read_text(encoding="utf-8")
    assert "GEMINI_CLASSIFIER_TIMEOUT_MS=20000" in text


def test_the_unread_variables_are_gone_from_the_example():
    text = ENV_EXAMPLE.read_text(encoding="utf-8")
    assert "PERSON_MATCH_MIN" not in text
    assert "S3_ENDPOINT_URL_IAM" not in text
