"""
intelligence/gemini_ads_client.py — Gemini for the ONE ads-verdict call (P4.1 A2).

This client is the ads-side Gemini provider. It is deliberately ISOLATED
from the video pipeline: it never imports ``agents/base.py``, never touches
``GEMINI_KEY`` / ``GEMINI_API_KEY_VIDEO`` through ``config/api_keys.py``, and
uses no shared threading lock or retry/backoff code. The video stages keep the
same key, models and locking they always had.

Configuration (all resolved through ``config.provider_settings``):

* ``GEMINI_API_KEY_ADS`` — the ads key. Optional alias ``GEMINI_API_KEY_VIDEO``
  is used only when the ads variable is unset; nothing else is read.
* ``GEMINI_MODEL_ADS`` — default ``gemini-3.7-flash`` (already priced in
  ``worker/cost_router.py``).
* ``GEMINI_THINKING_LEVEL_ADS`` — ``LOW``, ``MEDIUM`` or ``HIGH``, default
  ``MEDIUM``. Validated the same way ``preprocessor/ocr_facts.py`` validates the
  OCR level (uppercased, anything else is a clear error).

Verified against the installed ``google-genai==2.19.0`` (``requirements.lock``):

* Async call path: ``client.aio.models.generate_content(model=..., contents=...,
  config=...)``; the client is created per call and closed with
  ``await client.aio.aclose()``.
* Native structured output: ``types.GenerateContentConfig(
  response_mime_type="application/json", response_schema=<Pydantic model>)``.
  A schema the API rejects is retried ONCE without ``response_schema`` while
  still asking for ``application/json``, mirroring the existing fallback in
  ``agents/base.py`` (the prompt already demands JSON).
* Token usage: ``response.usage_metadata.prompt_token_count`` (input),
  ``candidates_token_count`` (output) and ``thoughts_token_count`` (thinking).
* Finish reason: ``response.candidates[0].finish_reason`` is a
  ``types.FinishReason`` value; ``MAX_TOKENS`` is normalised to the string
  ``"length"`` because ``intelligence/ads_verdict.py``'s ``_is_truncation()``
  matches that exact value.

TEXT ONLY. Never send an image, a video or a base64 blob here: this module only
ever passes a plain prompt string.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field
from typing import Any

from google import genai
from google.genai import types
from pydantic import BaseModel

from config.provider_settings import resolve_provider_value
from worker.cost_router import CostRouter

logger = logging.getLogger("intelligence.gemini_ads")

KEY_ENV = "GEMINI_API_KEY_ADS"
KEY_ALIASES = ("GEMINI_API_KEY_VIDEO",)
MODEL_ENV = "GEMINI_MODEL_ADS"
DEFAULT_MODEL = "gemini-3.7-flash"
THINKING_ENV = "GEMINI_THINKING_LEVEL_ADS"
THINKING_LEVELS = ("LOW", "MEDIUM", "HIGH")
DEFAULT_THINKING_LEVEL = "MEDIUM"
DEFAULT_MAX_TOKENS = 16384
DEFAULT_TIMEOUT_SEC = 120.0
_FENCE_RE = re.compile(r"^```(?:json)?\s*(.*?)\s*```$", re.DOTALL)


class GeminiAdsError(RuntimeError):
    """A failed Gemini ads call (API error, empty content or unparseable JSON)."""


class GeminiAdsKeyError(GeminiAdsError):
    """GEMINI_API_KEY_ADS (or its GEMINI_API_KEY_VIDEO alias) is not configured."""


class GeminiAdsEmptyContentError(GeminiAdsError):
    """The response carried no text (finish_reason is kept in ``last_result``)."""


class GeminiAdsJSONError(GeminiAdsError):
    """The model answered, but not with the JSON object we asked for."""


@dataclass
class GeminiAdsResult:
    content: str
    model: str
    finish_reason: str | None
    input_tokens: int = 0
    output_tokens: int = 0
    reasoning_tokens: int = 0
    raw: Any = field(default=None, repr=False)


def _parse_json_content(text: str) -> dict[str, Any]:
    """Strip a stray code fence / surrounding prose and return the JSON object."""
    cleaned = (text or "").strip()
    fence = _FENCE_RE.match(cleaned)
    if fence:
        cleaned = fence.group(1).strip()
    if not cleaned.startswith("{"):
        start, end = cleaned.find("{"), cleaned.rfind("}")
        if start != -1 and end > start:
            cleaned = cleaned[start : end + 1]
    try:
        payload = json.loads(cleaned)
    except (TypeError, ValueError) as exc:
        raise GeminiAdsJSONError(
            f"Gemini returned non-JSON content ({type(exc).__name__}): "
            f"{cleaned[:160]!r}"
        ) from exc
    if not isinstance(payload, dict):
        raise GeminiAdsJSONError(
            f"Gemini returned JSON of type {type(payload).__name__}, expected an object"
        )
    return payload


def _looks_like_schema_rejection(msg: str) -> bool:
    """True only when the API refused the response_schema itself.

    Other 400s (a bad thinking level, a bad key, an unknown model) must raise
    immediately: retrying those without the schema cannot help and the log would
    wrongly blame the schema. Rate-limit/quota messages are handled by the caller
    and are never schema rejections either.
    """
    lowered = msg.lower()
    not_schema = (
        "429", "rate limit", "quota", "resourceexhausted",
        "thinking", "thinking_level",
        "api key", "api_key", "permission", "unauthenticated",
    )
    if any(marker in lowered for marker in not_schema):
        return False
    if "model" in lowered and "not found" in lowered:
        return False
    if any(
        marker in lowered
        for marker in ("response_schema", "response schema", "response_json_schema", "responseschema")
    ):
        return True
    return "schema" in lowered and any(
        marker in lowered for marker in ("invalid", "unsupported", "not supported", "400")
    )


def _finish_reason(response) -> str | None:
    """``MAX_TOKENS`` -> ``"length"``; every other value lower-cased."""
    candidates = getattr(response, "candidates", None) or []
    if not candidates:
        return None
    raw = getattr(candidates[0], "finish_reason", None)
    if raw is None:
        return None
    value = getattr(raw, "value", raw)
    text = str(value or "").strip().upper()
    if not text:
        return None
    if text == "MAX_TOKENS":
        return "length"
    return text.lower()


def _response_text(response) -> str:
    try:
        text = response.text
    except Exception:
        return ""
    return text if isinstance(text, str) else ""


def resolve_thinking_level(value: str | None = None) -> str:
    """``GEMINI_THINKING_LEVEL_ADS`` -> LOW / MEDIUM / HIGH.

    Validation mirrors ``preprocessor/ocr_facts.py``'s ``resolve_thinking_level``
    (uppercase, no silent fallback); it is re-implemented here instead of
    imported so this module stays independent of the video pipeline.
    """
    raw = value if value is not None else resolve_provider_value(
        THINKING_ENV, default=DEFAULT_THINKING_LEVEL
    )
    text = str(raw or "").strip().upper()
    if not text:
        return DEFAULT_THINKING_LEVEL
    if text not in THINKING_LEVELS:
        raise ValueError(
            f"{THINKING_ENV} must be one of {', '.join(THINKING_LEVELS)} "
            f"(got {raw!r}); MINIMAL is not allowed for the ads verdict"
        )
    return text


class GeminiAdsClient:
    """Async Gemini client for the ads verdict; independent of the video pipeline.

    Drop-in for the interface ``intelligence/ads_verdict.py`` uses: ``.model``,
    a settable ``.max_tokens``, ``.last_result`` and
    ``await ask_json(prompt, schema, system=..., stage=...)``.
    """

    def __init__(
        self,
        *,
        api_key: str | None = None,
        model: str | None = None,
        max_tokens: int = DEFAULT_MAX_TOKENS,
        thinking_level: str | None = None,
        temperature: float | None = None,
        timeout_sec: float = DEFAULT_TIMEOUT_SEC,
        cost_router: CostRouter | None = None,
    ):
        if int(max_tokens) <= 0:
            raise ValueError(f"max_tokens must be positive, got {max_tokens!r}")
        self._api_key = (api_key or "").strip()
        self._model = (model or "").strip()
        self._thinking_level = (thinking_level or "").strip().upper()
        self.max_tokens = int(max_tokens)
        self.temperature = None if temperature is None else float(temperature)
        self.timeout_sec = float(timeout_sec)
        self.cost_router = cost_router or CostRouter()
        # The last parsed response, so a caller can report token usage without another call.
        self.last_result: GeminiAdsResult | None = None
        # Fail fast (and inside generate_verdict's "no key" branch) when neither
        # GEMINI_API_KEY_ADS nor its GEMINI_API_KEY_VIDEO alias is configured.
        self._resolved_key = ""
        self._resolved_key = self.api_key

    @property
    def api_key(self) -> str:
        key = self._api_key or self._resolved_key
        if not key:
            key = resolve_provider_value(KEY_ENV, aliases=KEY_ALIASES)
        key = (key or "").strip()
        if not key:
            raise GeminiAdsKeyError(
                f"{KEY_ENV} is not set and its {KEY_ALIASES[0]} fallback is not set "
                f"either. Add {KEY_ENV} to the backend .env file or to "
                f"Settings > API Keys & Secrets."
            )
        return key

    @property
    def model(self) -> str:
        return self._model or resolve_provider_value(MODEL_ENV, default=DEFAULT_MODEL)

    @property
    def thinking_level(self) -> str:
        return resolve_thinking_level(self._thinking_level or None)

    def build_config(
        self,
        schema: type[BaseModel] | None,
        *,
        system: str | None = None,
    ) -> types.GenerateContentConfig:
        """The exact request config (exported so a test can assert it)."""
        kwargs: dict[str, Any] = {
            "response_mime_type": "application/json",
            "max_output_tokens": self.max_tokens,
            "thinking_config": types.ThinkingConfig(thinking_level=self.thinking_level),
        }
        if schema is not None:
            kwargs["response_schema"] = schema
        if system:
            kwargs["system_instruction"] = system
        if self.temperature is not None:
            kwargs["temperature"] = self.temperature
        return types.GenerateContentConfig(**kwargs)

    async def ask_json(
        self,
        prompt: str,
        schema: type[BaseModel],
        *,
        system: str | None = None,
        stage: str = "ads_report",
    ) -> BaseModel:
        """One Gemini call with native structured output, validated by ``schema``.

        The response schema is preferred. If the API rejects the schema itself,
        the call is retried once without ``response_schema`` (the JSON mime type
        stays, and the prompt already demands JSON), mirroring ``agents/base.py``.
        ``pydantic.ValidationError`` is allowed to propagate so the caller's
        existing ``except ValidationError`` branch still works.
        """
        try:
            response = await self._generate(prompt, schema=schema, system=system)
        except Exception as exc:
            if schema is None or not _looks_like_schema_rejection(str(exc)):
                raise
            logger.warning(
                "Gemini rejected the response_schema (%s, model=%s); "
                "falling back to a JSON-only prompt",
                type(exc).__name__, self.model,
            )
            response = await self._generate(prompt, schema=None, system=system)

        result = self._parse_response(response)
        self.last_result = result
        self._record_usage(result, stage)
        if not result.content.strip():
            raise GeminiAdsEmptyContentError(
                "Gemini returned empty message content "
                f"(finish_reason={result.finish_reason!r}); raise max_tokens "
                "or inspect the response, do not treat it as an empty answer"
            )
        payload = _parse_json_content(result.content)
        return schema.model_validate(payload)

    # ------------------------------------------------------------------ #
    # internals
    # ------------------------------------------------------------------ #
    async def _generate(self, prompt: str, *, schema, system: str | None):
        """One independent API call: no lock, no shared retry, per-call client."""
        client = genai.Client(
            api_key=self.api_key,
            http_options=types.HttpOptions(timeout=int(self.timeout_sec * 1000)),
        )
        config = self.build_config(schema, system=system)
        logger.info(
            "Gemini ads call: model=%s stage_config=thinking:%s schema=%s max_output_tokens=%d",
            self.model, self.thinking_level, schema.__name__ if schema else "none",
            self.max_tokens,
        )
        try:
            return await client.aio.models.generate_content(
                model=self.model,
                contents=prompt,
                config=config,
            )
        finally:
            try:
                await client.aio.aclose()
            except Exception:  # closing must never mask the real result/error
                logger.debug("Gemini ads client close skipped", exc_info=True)

    def _parse_response(self, response) -> GeminiAdsResult:
        usage = getattr(response, "usage_metadata", None)
        return GeminiAdsResult(
            content=_response_text(response),
            model=self.model,
            finish_reason=_finish_reason(response),
            input_tokens=int(getattr(usage, "prompt_token_count", 0) or 0),
            output_tokens=int(getattr(usage, "candidates_token_count", 0) or 0),
            reasoning_tokens=int(getattr(usage, "thoughts_token_count", 0) or 0),
            raw=response,
        )

    def _record_usage(self, result: GeminiAdsResult, stage: str) -> None:
        """One usage_events row per call, at the gemini-3.7-flash rate.

        Thinking tokens are billed at the output rate, so they are included in
        ``output_tokens`` here (the result still reports them separately).
        """
        try:
            self.cost_router.log_usage(
                None,
                "gemini",
                result.model,
                input_tokens=result.input_tokens,
                output_tokens=result.output_tokens + result.reasoning_tokens,
                stage=stage,
            )
        except Exception as exc:  # the ledger must never break the call
            logger.warning("Gemini ads usage logging skipped: %s", type(exc).__name__)
