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
    with patch.object(probe_provider, "chat_completion_with_meta", side_effect=error):
        result = probe_provider.run_text_probe()
    assert result["works"] is False
    assert result["stop"] is True
    assert result["stop_reason"] == "model_not_available"
    assert result["http_status"] == 403
    assert "model not available on plan" in result["message"]


META = {
    "http_status": 200,
    "finish_reason": "stop",
    "prompt_tokens": 4,
    "completion_tokens": 8,
    "reasoning_tokens": 0,
    "content_length": 13,
    "response_fields": ["choices", "id", "usage"],
    "message_fields": ["content", "reasoning_content", "role"],
    "has_reasoning_field": True,
}


def test_candidate_probe_stops_at_the_first_passing_model(capsys):
    calls = []

    def fake_call(prompt, **kwargs):
        calls.append(kwargs)
        return '{"ok": true}', dict(META)

    with patch.object(probe_provider, "chat_completion_with_meta", side_effect=fake_call), \
         patch.object(probe_provider.COMMANDCODE_KEY, "get_key", return_value="sk-live-secret"):
        passed, results = probe_provider.probe_candidate_models(["first", "second"])

    assert passed == "first"
    assert [item["model"] for item in results] == ["first"]
    assert calls == [{"model_name": "first", "max_tokens": 16, "timeout_ms": 25000}]
    assert results[0]["finish_reason"] == "stop"
    assert results[0]["completion_tokens"] == 8
    assert results[0]["response_fields"] == ["choices", "id", "usage"]
    assert results[0]["message_fields"] == ["content", "reasoning_content", "role"]
    output = capsys.readouterr().out
    assert "sk-live-secret" not in output
    # Field names are reported; the reasoning field's value is never read or printed.
    assert "reasoning_content" in output


def test_candidate_probe_tries_the_second_model_after_a_refusal(capsys):
    refusal = ProviderHTTPError(403, '{"error":{"message":"MODEL_NOT_IN_PLAN"}}')

    with patch.object(probe_provider, "chat_completion_with_meta",
                      side_effect=[refusal, ('{"ok": true}', dict(META))]) as call:
        passed, results = probe_provider.probe_candidate_models(["refused", "allowed"])

    assert passed == "allowed"
    assert [item["model"] for item in results] == ["refused", "allowed"]
    assert [item["works"] for item in results] == [False, True]
    assert [item.get("http_status") for item in results] == [403, 200]
    assert [kwargs["model_name"] for _, kwargs in call.call_args_list] == ["refused", "allowed"]
    assert "fake-key" not in capsys.readouterr().out


def test_candidate_probe_reports_all_refusals_in_order(capsys):
    refusal = ProviderHTTPError(403, '{"error":{"message":"MODEL_NOT_IN_PLAN"}}')
    models = ["a", "b", "c", "d"]

    with patch.object(probe_provider, "chat_completion_with_meta", side_effect=[refusal] * 4) as call:
        passed, results = probe_provider.probe_candidate_models(models)

    assert passed is None
    assert [item["model"] for item in results] == models
    assert all(item["works"] is False for item in results)
    assert [kwargs["model_name"] for _, kwargs in call.call_args_list] == models
    assert "fake-key" not in capsys.readouterr().out
