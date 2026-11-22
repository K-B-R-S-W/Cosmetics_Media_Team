import json
from unittest.mock import MagicMock, patch
import pytest

from agents.base import (
    GeminiExhaustedError,
    GeminiResponseError,
    call_gemini,
    resolve_model,
    set_usage_sink,
)
from config.api_keys import GEMINI_KEY


@pytest.fixture(autouse=True)
def _video_key(monkeypatch):
    """P4.1: the single GEMINI_API_KEY_VIDEO key, independent of the developer .env."""
    monkeypatch.setenv("GEMINI_API_KEY_VIDEO", "test-key")
    GEMINI_KEY.reload_key()
    yield
    GEMINI_KEY.reload_key()


def _patched_client():
    """Patch agents.base.genai.Client and return (client_mock, context manager)."""
    return patch("agents.base.genai.Client")


def test_call_gemini_raises_quota_exhausted():
    with _patched_client() as mock_client_cls, \
         patch("agents.base.time.sleep"):
        client = MagicMock()
        client.models.generate_content.side_effect = Exception("429 ResourceExhausted: quota exceeded")
        mock_client_cls.return_value = client

        with pytest.raises(GeminiExhaustedError, match="capacity exhausted"):
            call_gemini("test prompt")


def test_call_gemini_raises_json_response_error():
    with _patched_client() as mock_client_cls, \
         patch("agents.base.time.sleep"):
        client = MagicMock()
        mock_resp = MagicMock()
        mock_resp.text = "NOT JSON"
        client.models.generate_content.return_value = mock_resp
        mock_client_cls.return_value = client

        with pytest.raises(GeminiResponseError, match="valid JSON"):
            call_gemini("test prompt")


def test_call_gemini_returns_dict_on_success():
    with _patched_client() as mock_client_cls:
        client = MagicMock()
        mock_resp = MagicMock()
        mock_resp.text = json.dumps({"findings": []})
        client.models.generate_content.return_value = mock_resp
        mock_client_cls.return_value = client

        result = call_gemini("test prompt")
        assert isinstance(result, dict)
        assert result == {"findings": []}


def test_call_gemini_passes_json_mode_and_model(monkeypatch):
    monkeypatch.setenv("GEMINI_MODEL", "gemini-3.1-pro-preview")
    with _patched_client() as mock_client_cls:
        client = MagicMock()
        mock_resp = MagicMock()
        mock_resp.text = json.dumps({"ok": True})
        client.models.generate_content.return_value = mock_resp
        mock_client_cls.return_value = client

        call_gemini("test prompt")

        kwargs = client.models.generate_content.call_args.kwargs
        assert kwargs["model"] == "gemini-3.1-pro-preview"
        assert kwargs["config"].response_mime_type == "application/json"
        assert kwargs["contents"][0] == "test prompt"


def test_resolve_model_prefers_stage_override(monkeypatch):
    monkeypatch.setenv("GEMINI_MODEL", "gemini-3.1-pro-preview")
    monkeypatch.setenv("GEMINI_MODEL_JUDGE", "gemini-2.5-flash")

    assert resolve_model("judge") == "gemini-2.5-flash"
    assert resolve_model("vision") == "gemini-3.1-pro-preview"
    assert resolve_model() == "gemini-3.1-pro-preview"


def test_resolve_model_ignores_empty_overrides(monkeypatch):
    monkeypatch.setenv("GEMINI_MODEL", "gemini-3.1-pro-preview")
    monkeypatch.setenv("GEMINI_MODEL_TRANSCRIBE", "   ")

    assert resolve_model("transcribe") == "gemini-3.1-pro-preview"


def test_resolve_model_defaults_to_3_1_pro(monkeypatch):
    monkeypatch.delenv("GEMINI_MODEL", raising=False)
    monkeypatch.delenv("GEMINI_MODEL_VISION", raising=False)

    assert resolve_model() == "gemini-3.1-pro-preview"
    assert resolve_model("vision") == "gemini-3.1-pro-preview"


def test_call_gemini_uses_the_stage_model(monkeypatch):
    monkeypatch.setenv("GEMINI_MODEL", "gemini-3.1-pro-preview")
    monkeypatch.setenv("GEMINI_MODEL_NARRATIVE", "gemini-2.5-flash")

    with _patched_client() as mock_client_cls:
        client = MagicMock()
        mock_resp = MagicMock()
        mock_resp.text = json.dumps({"narrative": "ok"})
        client.models.generate_content.return_value = mock_resp
        mock_client_cls.return_value = client

        call_gemini("prompt", stage="narrative")
        assert client.models.generate_content.call_args.kwargs["model"] == "gemini-2.5-flash"


def test_resolve_model_events_prefers_the_events_override(monkeypatch):
    monkeypatch.setenv("GEMINI_MODEL_VISION", "gemini-3.1-pro-preview")
    monkeypatch.setenv("GEMINI_MODEL_EVENTS", "gemini-4-argon")
    assert resolve_model("events") == "gemini-4-argon"


def test_resolve_model_events_falls_back_to_the_vision_model(monkeypatch):
    monkeypatch.setenv("GEMINI_MODEL", "gemini-3.1-pro-preview")
    monkeypatch.setenv("GEMINI_MODEL_VISION", "gemini-3.8-flash")
    monkeypatch.delenv("GEMINI_MODEL_EVENTS", raising=False)
    assert resolve_model("events") == "gemini-3.8-flash"


def test_resolve_model_events_falls_back_to_the_default_model(monkeypatch):
    monkeypatch.setenv("GEMINI_MODEL", "gemini-3.1-pro-preview")
    monkeypatch.delenv("GEMINI_MODEL_VISION", raising=False)
    monkeypatch.delenv("GEMINI_MODEL_EVENTS", raising=False)
    assert resolve_model("events") == "gemini-3.1-pro-preview"


def test_call_gemini_retries_503_with_backoff_then_succeeds():
    sleeps: list[float] = []
    with _patched_client() as mock_client_cls, \
         patch("agents.base.time.sleep", side_effect=sleeps.append):
        client = MagicMock()
        response = MagicMock()
        response.text = json.dumps({"ok": True})
        client.models.generate_content.side_effect = [
            Exception("503 ServiceUnavailable"),
            Exception("503 ServiceUnavailable"),
            response,
        ]
        mock_client_cls.return_value = client

        assert call_gemini("prompt") == {"ok": True}

    assert sleeps == [2.0, 6.0]


def test_call_gemini_retries_429_with_backoff():
    sleeps: list[float] = []
    with _patched_client() as mock_client_cls, \
         patch("agents.base.time.sleep", side_effect=sleeps.append):
        client = MagicMock()
        response = MagicMock()
        response.text = json.dumps({"ok": True})
        client.models.generate_content.side_effect = [Exception("429 Too Many Requests"), response]
        mock_client_cls.return_value = client

        assert call_gemini("prompt") == {"ok": True}

    assert sleeps == [2.0]


def test_call_gemini_does_not_backoff_for_other_errors():
    sleeps: list[float] = []
    with _patched_client() as mock_client_cls, \
         patch("agents.base.time.sleep", side_effect=sleeps.append):
        client = MagicMock()
        client.models.generate_content.side_effect = Exception("400 INVALID_ARGUMENT")
        mock_client_cls.return_value = client

        with pytest.raises(GeminiResponseError):
            call_gemini("prompt")

    assert 2.0 not in sleeps and 6.0 not in sleeps


def test_usage_sink_receives_real_token_counts():
    received = []
    with _patched_client() as mock_client_cls:
        client = MagicMock()
        mock_resp = MagicMock()
        mock_resp.text = json.dumps({"ok": True})
        mock_resp.usage_metadata = MagicMock(
            prompt_token_count=1200,
            candidates_token_count=340,
            thoughts_token_count=0,
        )
        client.models.generate_content.return_value = mock_resp
        mock_client_cls.return_value = client

        # RUN 5 / Step 3: the sink also receives the stage.
        set_usage_sink(lambda model, i, o, stage: received.append((model, i, o, stage)))
        try:
            call_gemini("prompt", model_name="gemini-3.1-pro-preview")
        finally:
            set_usage_sink(None)

    assert received == [("gemini-3.1-pro-preview", 1200, 340, None)]

