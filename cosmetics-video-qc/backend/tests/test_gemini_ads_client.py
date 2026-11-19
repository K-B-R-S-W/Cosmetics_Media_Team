"""Gemini ads client — native structured output, usage and key resolution (mocked).

No test here makes a network call: the google-genai client is replaced with a
fake whose ``aio.models.generate_content`` returns prepared responses, and every
provider setting is resolved through a patched ``resolve_provider_value``.
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest
from google.genai import types
from pydantic import BaseModel, ValidationError

from config.provider_settings import clear_provider_settings_cache
from intelligence import gemini_ads_client
from worker.cost_router import CostRouter


class _Answer(BaseModel):
    verdict: str
    score: int


def _response(
    text: str,
    *,
    finish=types.FinishReason.STOP,
    input_tokens: int = 1000,
    output_tokens: int = 2000,
    thought_tokens: int = 500,
):
    return SimpleNamespace(
        text=text,
        usage_metadata=SimpleNamespace(
            prompt_token_count=input_tokens,
            candidates_token_count=output_tokens,
            thoughts_token_count=thought_tokens,
        ),
        candidates=[SimpleNamespace(finish_reason=finish)],
    )


def _install_fake_sdk(monkeypatch, responses):
    """Replace genai.Client with a fake; return the recorded generate_content calls."""
    calls: list[dict] = []
    pending = list(responses)

    class _Models:
        async def generate_content(self, *, model, contents, config):
            calls.append({"model": model, "contents": contents, "config": config})
            item = pending.pop(0)
            if isinstance(item, Exception):
                raise item
            return item

    class _Aio:
        def __init__(self):
            self.models = _Models()
            self.closed = False

        async def aclose(self):
            self.closed = True

    def factory(*, api_key=None, http_options=None):
        return SimpleNamespace(api_key=api_key, http_options=http_options, aio=_Aio())

    monkeypatch.setattr(gemini_ads_client.genai, "Client", factory)
    return calls


def _client(**kwargs):
    """A client with a test key and a non-persisting ledger (no DB write)."""
    return gemini_ads_client.GeminiAdsClient(
        api_key="test-key", cost_router=CostRouter(persist=False), **kwargs
    )


def _run(coro):
    return asyncio.run(coro)


@pytest.fixture(autouse=True)
def _clean_settings_cache():
    clear_provider_settings_cache()
    yield
    clear_provider_settings_cache()


@pytest.fixture
def resolver(monkeypatch):
    """A fake resolver that returns each call's default and records the call."""
    calls: list[tuple[str, tuple[str, ...], str]] = []

    def fake(name, *, aliases=(), default="", force=False):
        calls.append((name, tuple(aliases), default))
        return default

    monkeypatch.setattr(gemini_ads_client, "resolve_provider_value", fake)
    return calls


def test_ask_json_uses_native_structured_output_and_returns_the_model(monkeypatch, resolver):
    calls = _install_fake_sdk(monkeypatch, [_response('{"verdict": "ok", "score": 9}')])
    client = _client()

    answer = _run(client.ask_json("judge this", _Answer, system="be brief", stage="ads_report"))

    assert isinstance(answer, _Answer)
    assert answer.score == 9
    sent = calls[0]
    assert sent["model"] == "gemini-3.7-flash"
    assert sent["contents"] == "judge this"
    assert sent["config"].response_mime_type == "application/json"
    assert sent["config"].response_schema is _Answer
    assert sent["config"].system_instruction == "be brief"
    assert sent["config"].max_output_tokens == gemini_ads_client.DEFAULT_MAX_TOKENS
    assert sent["config"].thinking_config.thinking_level == types.ThinkingLevel.MEDIUM
    assert client.last_result.input_tokens == 1000
    assert client.last_result.output_tokens == 2000
    assert client.last_result.reasoning_tokens == 500
    assert client.last_result.finish_reason == "stop"


def test_max_tokens_finish_reason_is_normalized_to_length(monkeypatch, resolver):
    _install_fake_sdk(monkeypatch, [_response("", finish=types.FinishReason.MAX_TOKENS)])
    router = CostRouter(persist=False)
    client = gemini_ads_client.GeminiAdsClient(api_key="test-key", cost_router=router)

    with pytest.raises(gemini_ads_client.GeminiAdsEmptyContentError) as excinfo:
        _run(client.ask_json("p", _Answer, stage="ads_report"))

    assert "length" in str(excinfo.value)
    assert client.last_result.finish_reason == "length"
    # The call spent tokens even though it produced no usable answer.
    assert router.records and router.records[0].provider == "gemini"


def test_cut_off_json_keeps_the_length_finish_reason(monkeypatch, resolver):
    _install_fake_sdk(
        monkeypatch,
        [_response('{"verdict": "The Sri La', finish=types.FinishReason.MAX_TOKENS)],
    )
    client = _client()

    with pytest.raises(gemini_ads_client.GeminiAdsJSONError):
        _run(client.ask_json("p", _Answer))

    assert client.last_result.finish_reason == "length"


def test_a_schema_mismatch_raises_the_pydantic_error(monkeypatch, resolver):
    _install_fake_sdk(monkeypatch, [_response('{"verdict": "ok"}')])
    client = _client()

    with pytest.raises(ValidationError):
        _run(client.ask_json("p", _Answer))


def test_the_key_falls_back_to_the_video_variable(monkeypatch):
    seen: list[tuple[str, tuple[str, ...]]] = []

    def fake_resolve(name, *, aliases=(), default="", force=False):
        seen.append((name, tuple(aliases)))
        configured = {"GEMINI_API_KEY_ADS": "", "GEMINI_API_KEY_VIDEO": "video-key"}
        for candidate in (name, *aliases):
            if configured.get(candidate):
                return configured[candidate]
        return default

    monkeypatch.setattr(gemini_ads_client, "resolve_provider_value", fake_resolve)
    client = gemini_ads_client.GeminiAdsClient()

    assert client.api_key == "video-key"
    assert seen == [("GEMINI_API_KEY_ADS", ("GEMINI_API_KEY_VIDEO",))]


def test_a_missing_key_names_gemini_api_key_ads(monkeypatch):
    monkeypatch.setattr(gemini_ads_client, "resolve_provider_value", lambda *a, **k: "")
    with pytest.raises(gemini_ads_client.GeminiAdsKeyError) as excinfo:
        gemini_ads_client.GeminiAdsClient()
    assert "GEMINI_API_KEY_ADS" in str(excinfo.value)


def test_a_rejected_schema_is_retried_once_without_it(monkeypatch, resolver):
    rejection = RuntimeError("400 INVALID_ARGUMENT: response_schema is not supported")
    calls = _install_fake_sdk(
        monkeypatch, [rejection, _response('{"verdict": "ok", "score": 5}')]
    )
    client = _client()

    answer = _run(client.ask_json("p", _Answer))

    assert answer.score == 5
    assert len(calls) == 2
    assert calls[0]["config"].response_schema is _Answer
    assert calls[1]["config"].response_schema is None
    assert calls[1]["config"].response_mime_type == "application/json"


def test_a_rate_limit_is_not_treated_as_a_schema_rejection(monkeypatch, resolver):
    calls = _install_fake_sdk(monkeypatch, [RuntimeError("429 RESOURCE_EXHAUSTED")])
    client = _client()

    with pytest.raises(RuntimeError, match="429"):
        _run(client.ask_json("p", _Answer))

    assert len(calls) == 1


def test_an_unsupported_thinking_level_is_not_a_schema_rejection(monkeypatch, resolver):
    error = RuntimeError(
        "400 INVALID_ARGUMENT: thinking level MINIMAL is not supported by this model"
    )
    calls = _install_fake_sdk(monkeypatch, [error])
    client = _client()

    with pytest.raises(RuntimeError, match="thinking level"):
        _run(client.ask_json("p", _Answer))

    assert len(calls) == 1


def test_a_bad_api_key_is_not_treated_as_a_schema_rejection(monkeypatch, resolver):
    error = RuntimeError(
        "400 INVALID_ARGUMENT: API key not valid. Please pass a valid API key."
    )
    calls = _install_fake_sdk(monkeypatch, [error])
    client = _client()

    with pytest.raises(RuntimeError, match="API key not valid"):
        _run(client.ask_json("p", _Answer))

    assert len(calls) == 1


def test_a_plain_400_is_not_a_schema_rejection(monkeypatch, resolver):
    error = RuntimeError("400 INVALID_ARGUMENT: request is malformed")
    calls = _install_fake_sdk(monkeypatch, [error])
    client = _client()

    with pytest.raises(RuntimeError, match="malformed"):
        _run(client.ask_json("p", _Answer))

    assert len(calls) == 1


def test_a_schema_mention_with_a_400_still_retries_once(monkeypatch, resolver):
    error = RuntimeError("400 INVALID_ARGUMENT: request schema is unsupported")
    calls = _install_fake_sdk(
        monkeypatch, [error, _response('{"verdict": "ok", "score": 4}')]
    )
    client = _client()

    answer = _run(client.ask_json("p", _Answer))

    assert answer.score == 4
    assert len(calls) == 2
    assert calls[1]["config"].response_schema is None


def test_usage_is_recorded_as_gemini_at_the_ads_stage(monkeypatch, resolver):
    _install_fake_sdk(monkeypatch, [_response('{"verdict": "ok", "score": 1}')])
    router = CostRouter(persist=False)
    client = gemini_ads_client.GeminiAdsClient(api_key="test-key", cost_router=router)

    _run(client.ask_json("p", _Answer, stage="ads_report"))

    record = router.records[0]
    assert record.provider == "gemini"
    assert record.model == "gemini-3.7-flash"
    assert record.stage == "ads_report"
    # Thinking is billed at the output rate, so it is part of output_tokens.
    assert (record.input_tokens, record.output_tokens) == (1000, 2500)
    assert record.estimated_cost_usd == 0.0011


def test_max_tokens_is_settable_and_reaches_the_request(monkeypatch, resolver):
    calls = _install_fake_sdk(monkeypatch, [_response('{"verdict": "ok", "score": 2}')])
    client = _client()

    client.max_tokens = 32768
    _run(client.ask_json("p", _Answer))

    assert calls[0]["config"].max_output_tokens == 32768


def test_thinking_level_is_validated_and_defaults_to_medium(monkeypatch):
    def fake(name, *, aliases=(), default="", force=False):
        if name == gemini_ads_client.THINKING_ENV:
            return "medium"
        return default

    monkeypatch.setattr(gemini_ads_client, "resolve_provider_value", fake)
    assert gemini_ads_client.GeminiAdsClient(api_key="k").thinking_level == "MEDIUM"

    monkeypatch.setattr(
        gemini_ads_client, "resolve_provider_value",
        lambda name, **kwargs: "minimal" if name == gemini_ads_client.THINKING_ENV
        else kwargs.get("default", ""),
    )
    client = gemini_ads_client.GeminiAdsClient(api_key="k")
    with pytest.raises(ValueError, match="GEMINI_THINKING_LEVEL_ADS"):
        _ = client.thinking_level


def test_the_documented_model_and_thinking_defaults():
    assert gemini_ads_client.DEFAULT_MODEL == "gemini-3.7-flash"
    assert gemini_ads_client.DEFAULT_THINKING_LEVEL == "MEDIUM"
