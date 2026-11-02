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


def test_usage_sink_receives_real_token_counts():
    received = []
    with _patched_client() as mock_client_cls:
        client = MagicMock()
        mock_resp = MagicMock()
        mock_resp.text = json.dumps({"ok": True})
        mock_resp.usage_metadata = MagicMock(prompt_token_count=1200, candidates_token_count=340)
        client.models.generate_content.return_value = mock_resp
        mock_client_cls.return_value = client

        set_usage_sink(lambda model, i, o: received.append((model, i, o)))
        try:
            call_gemini("prompt", model_name="gemini-3.1-pro-preview")
        finally:
            set_usage_sink(None)

    assert received == [("gemini-3.1-pro-preview", 1200, 340)]

