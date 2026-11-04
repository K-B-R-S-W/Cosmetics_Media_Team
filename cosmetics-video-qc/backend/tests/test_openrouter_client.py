"""P4.1 STEP 1b — the OpenRouter ads/reporting client (mocked HTTP, no live call).

Covers the request body, the missing-key error, the empty-content error with its
finish_reason, the 429 retry, the JSON helper and the usage_events row.
"""

from __future__ import annotations

import asyncio
import json

import httpx
import pytest
from pydantic import BaseModel

from config.provider_settings import clear_provider_settings_cache
from intelligence.openrouter_client import (
    API_URL,
    DEFAULT_MODEL,
    JSON_ONLY_INSTRUCTION,
    MIN_MAX_TOKENS,
    OpenRouterClient,
    OpenRouterEmptyContentError,
    OpenRouterJSONError,
    OpenRouterKeyError,
    OpenRouterResult,
    parse_json_content,
)
from worker.cost_router import CostRouter


class _Answer(BaseModel):
    verdict: str
    score: int


def _reply(content: str, *, finish_reason: str = "stop", cost=0.0) -> dict:
    return {
        "id": "gen-test",
        "model": "nvidia/nemotron-3.5-lightning:free",
        "choices": [
            {
                "message": {"role": "assistant", "content": content},
                "finish_reason": finish_reason,
            }
        ],
        "usage": {
            "prompt_tokens": 120,
            "completion_tokens": 64,
            "total_tokens": 184,
            "completion_tokens_details": {"reasoning_tokens": 48},
            "cost": cost,
        },
    }


def _client(handler, **kwargs):
    """A client wired to a MockTransport and a non-persisting ledger."""
    router = kwargs.pop("cost_router", CostRouter(persist=False))
    sleeps: list[float] = []

    async def _sleep(seconds):
        sleeps.append(seconds)

    client = OpenRouterClient(
        api_key="test-key",
        model=DEFAULT_MODEL,
        transport=httpx.MockTransport(handler),
        cost_router=router,
        sleep=_sleep,
        **kwargs,
    )
    return client, router, sleeps


def _run(coro):
    return asyncio.run(coro)


@pytest.fixture(autouse=True)
def _clean_settings_cache():
    clear_provider_settings_cache()
    yield
    clear_provider_settings_cache()


def test_request_body_has_reasoning_exclude_and_a_large_max_tokens():
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(200, json=_reply("hello"))

    client, _router, _sleeps = _client(handler)
    _run(client.ask("one line please", stage="ads_report"))

    body = seen[0]
    assert body["model"] == DEFAULT_MODEL
    assert body["max_tokens"] == 4096
    assert body["max_tokens"] >= MIN_MAX_TOKENS
    assert body["reasoning"] == {"effort": "low", "exclude": True}
    assert "response_format" not in body, "this model has no structured outputs"
    assert body["messages"] == [{"role": "user", "content": "one line please"}]


def test_the_key_is_sent_as_a_bearer_token_and_never_logged(caplog):
    headers: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        headers.append(request.headers.get("authorization", ""))
        return httpx.Response(200, json=_reply("hello"))

    client, _router, _sleeps = _client(handler)
    _run(client.ask("hi"))
    assert headers == ["Bearer test-key"]
    assert "test-key" not in caplog.text


def test_a_small_max_tokens_is_rejected():
    with pytest.raises(ValueError) as excinfo:
        OpenRouterClient(api_key="test-key", max_tokens=128)
    assert "max_tokens" in str(excinfo.value)


def test_a_missing_key_names_the_variable():
    from unittest.mock import patch

    # The resolver is the only source of the key: with nothing configured it returns
    # "" and the client must refuse, naming the variable (no Gemini fallback).
    with patch("intelligence.openrouter_client.resolve_provider_value", return_value=""):
        client = OpenRouterClient()
        with pytest.raises(OpenRouterKeyError) as excinfo:
            _run(client.ask("hi"))
    assert "OPENROUTER_API_KEY" in str(excinfo.value)


def test_empty_content_raises_with_the_finish_reason():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_reply("", finish_reason="length"))

    client, router, _sleeps = _client(handler)
    with pytest.raises(OpenRouterEmptyContentError) as excinfo:
        _run(client.ask("hi", stage="ads_report"))
    assert "length" in str(excinfo.value)
    # the tokens were spent, so the call is still on the ledger
    assert router.records and router.records[0].provider == "openrouter"



def test_a_429_is_retried_and_then_succeeds():
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) == 1:
            return httpx.Response(429, json={"error": {"message": "Rate limit exceeded"}})
        return httpx.Response(200, json=_reply("ok"))

    client, _router, sleeps = _client(handler)
    result = _run(client.ask("hi"))
    assert result == "ok"
    assert len(calls) == 2
    assert sleeps == [2.0]


def test_a_5xx_is_retried_and_then_gives_up_clearly():
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(503, json={"error": {"message": "upstream unavailable"}})

    client, _router, sleeps = _client(handler)
    with pytest.raises(Exception) as excinfo:
        _run(client.ask("hi"))
    assert "503" in str(excinfo.value) or "attempts" in str(excinfo.value)
    assert len(calls) == 4, "one attempt plus three retries"
    assert sleeps == [2.0, 6.0, 15.0]


def test_a_4xx_is_not_retried():
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(401, json={"error": {"message": "no auth"}})

    client, _router, _sleeps = _client(handler)
    with pytest.raises(Exception) as excinfo:
        _run(client.ask("hi"))
    assert "401" in str(excinfo.value)
    assert len(calls) == 1


def test_usage_events_row_uses_the_openrouter_provider_and_stage():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_reply("hello"))

    client, router, _sleeps = _client(handler)
    _run(client.ask("hi", stage="ads_report"))
    record = router.records[0]
    assert record.provider == "openrouter"
    assert record.stage == "ads_report"
    assert record.model == "nvidia/nemotron-3.5-lightning:free"
    assert (record.input_tokens, record.output_tokens) == (120, 64)
    assert record.estimated_cost_usd == 0.0, "a free call costs 0 and is still counted"


def test_a_reported_cost_is_kept_instead_of_a_zero():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_reply("hello", cost=0.00042))

    client, router, _sleeps = _client(handler)
    _run(client.ask("hi"))
    assert router.records[0].estimated_cost_usd == 0.00042



def test_json_helper_strips_code_fences():
    payload = parse_json_content('```json\n{"verdict": "ok", "score": 7}\n```')
    assert payload == {"verdict": "ok", "score": 7}


def test_json_helper_strips_surrounding_prose():
    assert parse_json_content('Here you go: {"a": 1} thanks') == {"a": 1}


def test_json_helper_rejects_malformed_output():
    with pytest.raises(OpenRouterJSONError):
        parse_json_content("not json at all")
    with pytest.raises(OpenRouterJSONError):
        parse_json_content("[1, 2, 3]")


def test_ask_json_returns_a_validated_model():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_reply('```json\n{"verdict": "ok", "score": 9}\n```'))

    client, _router, _sleeps = _client(handler)
    answer = _run(client.ask_json("judge this", _Answer, stage="ads_report"))
    assert isinstance(answer, _Answer)
    assert answer.score == 9


def test_ask_json_sends_the_json_only_instruction():
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(200, json=_reply('{"verdict": "ok", "score": 1}'))

    client, _router, _sleeps = _client(handler)
    _run(client.ask_json("judge this", _Answer))
    assert seen[0]["messages"][0]["content"].endswith(JSON_ONLY_INSTRUCTION)


def test_ask_json_rejects_json_that_does_not_match_the_schema():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_reply('{"verdict": "ok"}'))

    client, _router, _sleeps = _client(handler)
    with pytest.raises(OpenRouterJSONError) as excinfo:
        _run(client.ask_json("judge this", _Answer))
    assert "_Answer" in str(excinfo.value)


def test_images_are_refused_because_the_model_is_text_only():
    client = OpenRouterClient(api_key="test-key", model=DEFAULT_MODEL)
    with pytest.raises(ValueError) as excinfo:
        client.build_payload([{"role": "user", "content": [{"type": "image_url"}]}])
    assert "text-only" in str(excinfo.value)


def test_the_default_model_and_endpoint_are_the_documented_ones():
    assert API_URL == "https://openrouter.ai/api/v1/chat/completions"
    assert DEFAULT_MODEL == "nvidia/nemotron-3.5-lightning:free"


def test_the_result_carries_the_reasoning_tokens():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_reply("hello"))

    client, _router, _sleeps = _client(handler)
    result: OpenRouterResult = _run(
        client.complete([{"role": "user", "content": "hi"}])
    )
    assert result.reasoning_tokens == 48
    assert result.finish_reason == "stop"

