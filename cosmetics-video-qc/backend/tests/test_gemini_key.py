"""P4.1 STEP 1a — the single Gemini key.

The five-slot pool is gone: every video stage (vision, events, judge,
transcription, embeddings, OCR) reads GEMINI_API_KEY_VIDEO only, and a missing key
raises a clear error naming that variable. The old names are never read.
"""

from __future__ import annotations

from unittest.mock import patch

import pytest

from config.api_keys import GEMINI_KEY, GEMINI_POOL, MissingProviderKeyError, ProviderKey
from config.provider_settings import clear_provider_settings_cache

OLD_NAMES = ("GEMINI_API_KEY", *(f"GEMINI_API_KEY_{index}" for index in range(1, 6)))


def _no_db():
    return patch("db.client.get_db", side_effect=RuntimeError("db unavailable"))


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for name in (*OLD_NAMES, "GEMINI_API_KEY_VIDEO"):
        monkeypatch.delenv(name, raising=False)
    clear_provider_settings_cache()
    GEMINI_KEY.reload_key()
    yield
    GEMINI_KEY.reload_key()
    clear_provider_settings_cache()


def test_a_missing_key_names_the_video_variable(monkeypatch):
    for name in (*OLD_NAMES, "GEMINI_API_KEY_VIDEO"):
        monkeypatch.delenv(name, raising=False)
    clear_provider_settings_cache()
    GEMINI_KEY.reload_key()
    with _no_db():
        with pytest.raises(MissingProviderKeyError) as excinfo:
            GEMINI_KEY.get_key()
    message = str(excinfo.value)
    assert "GEMINI_API_KEY_VIDEO" in message
    assert "Settings > API Keys" in message
    GEMINI_KEY.reload_key()


def test_the_old_names_are_never_read_as_a_fallback(monkeypatch):
    for name in OLD_NAMES:
        monkeypatch.setenv(name, "old-key-value")
    with _no_db():
        with pytest.raises(MissingProviderKeyError):
            GEMINI_KEY.get_key()


def test_the_video_variable_is_the_only_source(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY_VIDEO", "video-key")
    with _no_db():
        assert GEMINI_KEY.get_key() == "video-key"


def test_one_key_is_not_a_pool(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY_VIDEO", "video-key")
    with _no_db():
        assert GEMINI_KEY.keys == ["video-key"]
        assert GEMINI_KEY.has_key is True
    assert GEMINI_POOL is GEMINI_KEY, "the eval/ alias must be the same single key"


def test_reload_key_forgets_the_cached_value(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY_VIDEO", "first")
    key = ProviderKey("GEMINI_API_KEY_VIDEO")
    with _no_db():
        assert key.get_key() == "first"
    monkeypatch.setenv("GEMINI_API_KEY_VIDEO", "second")
    with _no_db():
        assert key.get_key() == "first", "the value is cached until a reload"
        key.reload_key()
        assert key.get_key() == "second"


def test_a_missing_key_is_not_an_empty_string_for_has_key():
    with _no_db():
        assert GEMINI_KEY.has_key is False
        assert GEMINI_KEY.get_key(raise_on_missing=False) == ""


def test_the_video_call_uses_the_single_key(monkeypatch):
    """call_gemini must reach the SDK with the GEMINI_API_KEY_VIDEO value."""
    from agents import base as agent_base

    monkeypatch.setenv("GEMINI_API_KEY_VIDEO", "video-key")
    with _no_db(), patch.object(agent_base.genai, "Client") as client_cls:
        client = client_cls.return_value
        client.models.generate_content.return_value.text = '{"ok": true}'
        result = agent_base.call_gemini("prompt", model_name="gemini-3.8-flash")
    assert result == {"ok": True}
    assert client_cls.call_args.kwargs["api_key"] == "video-key"
