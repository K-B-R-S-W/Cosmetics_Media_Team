"""V1b Step 2 — mocked-HTTP tests for the provider model probe."""

from __future__ import annotations

import json
from unittest.mock import MagicMock, patch

from agents.openai_compat import ProviderHTTPError
from scripts import probe_provider

MODEL = "google/gemini-4-argon"


def _client(status: int, payload=None):
    client = MagicMock()
    client.__enter__.return_value = client
    client.__exit__.return_value = False
    response = MagicMock(status_code=status)
    response.json.return_value = payload if payload is not None else {}
    client.get.return_value = response
    return client


def _fetch(client):
    with patch.object(probe_provider.COMMANDCODE_KEY, "get_key", return_value="fake-key"), \
         patch.object(probe_provider.httpx, "Client", return_value=client):
        return probe_provider.fetch_models()


def test_model_present_continues():
    result = _fetch(_client(200, {"data": [{"id": MODEL}, {"id": "other-model"}]}))
    assert result["model_ids"] == [MODEL, "other-model"]
    assert probe_provider.classify_models_result(result, MODEL)["action"] == "continue"
    assert "fake-key" not in json.dumps(result)


def test_model_missing_stops():
    result = _fetch(_client(200, {"data": [{"id": "other-model"}]}))
    action = probe_provider.classify_models_result(result, MODEL)
    assert action == {"action": "stop_missing", "reason": "configured model is not in the model list"}


def test_403_stops():
    result = _fetch(_client(403))
    action = probe_provider.classify_models_result(result, MODEL)
    assert action["action"] == "stop_auth"
    assert action["reason"] == "HTTP 403"


def test_unsupported_models_endpoint_continues():
    result = _fetch(_client(404))
    action = probe_provider.classify_models_result(result, MODEL)
    assert action["action"] == "unsupported"
    assert action["reason"] == "HTTP 404"


def test_plan_refusal_on_text_call_stops_with_status_and_message():
    error = ProviderHTTPError(403, '{"error":{"message":"model not available on plan"}}')
    with patch.object(probe_provider, "chat_completion", side_effect=error):
        result = probe_provider.run_text_probe()
    assert result["works"] is False
    assert result["stop"] is True
    assert result["stop_reason"] == "model_not_available"
    assert result["http_status"] == 403
    assert "model not available on plan" in result["message"]
