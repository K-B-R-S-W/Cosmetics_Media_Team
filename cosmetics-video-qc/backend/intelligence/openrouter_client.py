"""
intelligence/openrouter_client.py — the OpenRouter chat-completions client (P4.1).

This is the provider for competitor AD and REPORTING text work (for example the
A2 analyst verdict and report). Gemini is never used here and this module never
falls back to it: the credential is OPENROUTER_API_KEY only, and a missing key
raises OpenRouterKeyError naming that variable.

TEXT ONLY. The configured model (nvidia/nemotron-3.5-lightning:free) has
modality text->text, so this client only ever sends text. Never send an image, a
video or a base64 blob to it; complete() rejects any message whose content is
not a plain string, so a multimodal part cannot slip in.

Verified against the live OpenRouter documentation and API on 2026-11-04:

* Endpoint: POST https://openrouter.ai/api/v1/chat/completions.
* Free variants (an id ending in :free): 20 requests/minute, 50 requests/day,
  and 1000 requests/day once at least 10 credits have been purchased (all time;
  the higher ceiling starts one credit below that threshold).
* nvidia/nemotron-3.5-lightning:free is still listed: 1M context,
  max_completion_tokens 65536, price 0, and its endpoint reports
  supported_parameters = reasoning, include_reasoning, temperature, max_tokens,
  seed, top_p, tools, tool_choice. response_format / structured_outputs are NOT
  in that list, so this client never sends response_format: ask_json() asks for
  JSON in the prompt, strips code fences and validates with Pydantic.
* Reasoning tokens are billed as output tokens and a one-line answer can spend
  almost the whole budget on reasoning, so max_tokens defaults to 4096 and a
  value below MIN_MAX_TOKENS is rejected instead of silently truncating.
* The free endpoint logs the session for security and to improve NVIDIA's
  products. Never send confidential information or personal data here;
  competitor ad data is public, which is why this is reporting only.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from dataclasses import dataclass, field
from typing import Any, Sequence

import httpx
from pydantic import BaseModel, ValidationError

from config.provider_settings import resolve_provider_value
from worker.cost_router import CostRouter

logger = logging.getLogger("intelligence.openrouter")

API_URL = "https://openrouter.ai/api/v1/chat/completions"
DEFAULT_MODEL = "nvidia/nemotron-3.5-lightning:free"
DEFAULT_MAX_TOKENS = 4096
# A small max_tokens is wasted on reasoning before any answer is written.
MIN_MAX_TOKENS = 512
DEFAULT_TEMPERATURE = 0.2
DEFAULT_TIMEOUT_SEC = 120.0
RETRYABLE_STATUS = {408, 429, 500, 502, 503, 504}
RETRY_BACKOFF_SEC = (2.0, 6.0, 15.0)
ALLOWED_ROLES = {"system", "user", "assistant"}
JSON_ONLY_INSTRUCTION = (
    "Return ONLY one valid JSON object. No prose, no markdown, no code fences."
)
_FENCE_RE = re.compile(r"^```(?:json)?\s*(.*?)\s*```$", re.DOTALL)


class OpenRouterError(RuntimeError):
    """A failed OpenRouter call (HTTP error, retries exhausted, bad answer)."""


class OpenRouterKeyError(OpenRouterError):
    """OPENROUTER_API_KEY is not configured."""


class OpenRouterEmptyContentError(OpenRouterError):
    """The response carried no message content (finish_reason is in the message)."""


class OpenRouterJSONError(OpenRouterError):
    """The model answered, but not with the JSON object we asked for."""


@dataclass
class OpenRouterResult:
    content: str
    model: str
    finish_reason: str | None
    input_tokens: int = 0
    output_tokens: int = 0
    reasoning_tokens: int = 0
    cost_usd: float | None = None
    raw: dict[str, Any] = field(default_factory=dict)

def parse_json_content(text: str) -> dict[str, Any]:
    """Strip markdown fences / surrounding prose and return the JSON object.

    Raises OpenRouterJSONError when the answer is not a JSON object, so a caller
    never receives a silently empty dict.
    """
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
        raise OpenRouterJSONError(
            f"OpenRouter returned non-JSON content ({type(exc).__name__}): "
            f"{cleaned[:160]!r}"
        ) from exc
    if not isinstance(payload, dict):
        raise OpenRouterJSONError(
            f"OpenRouter returned JSON of type {type(payload).__name__}, expected an object"
        )
    return payload


def _validate_messages(messages: Sequence[dict[str, Any]]) -> list[dict[str, str]]:
    """Reject anything that is not a plain text message (the model is text-only)."""
    if not isinstance(messages, (list, tuple)) or not messages:
        raise ValueError("messages must be a non-empty list of {role, content} dicts")
    validated: list[dict[str, str]] = []
    for message in messages:
        if not isinstance(message, dict):
            raise ValueError("every message must be a dict with role and content")
        role = str(message.get("role") or "").strip()
        content = message.get("content")
        if role not in ALLOWED_ROLES:
            raise ValueError(f"unsupported message role {role!r}")
        if not isinstance(content, str):
            raise ValueError(
                "message content must be a plain string: this model is text-only and "
                "never accepts images, video or other content parts"
            )
        validated.append({"role": role, "content": content})
    return validated


class OpenRouterClient:
    """Async OpenRouter client for text-only ad/reporting work."""

    def __init__(
        self,
        *,
        api_key: str | None = None,
        model: str | None = None,
        max_tokens: int = DEFAULT_MAX_TOKENS,
        temperature: float = DEFAULT_TEMPERATURE,
        timeout_sec: float = DEFAULT_TIMEOUT_SEC,
        cost_router: CostRouter | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep=asyncio.sleep,
    ):
        if max_tokens < MIN_MAX_TOKENS:
            raise ValueError(
                f"max_tokens={max_tokens} is too small: reasoning alone can use most of "
                f"the budget, use at least {MIN_MAX_TOKENS}"
            )
        self._api_key = (api_key or "").strip()
        self._model = (model or "").strip()
        self.max_tokens = int(max_tokens)
        self.temperature = float(temperature)
        self.timeout_sec = float(timeout_sec)
        self.cost_router = cost_router or CostRouter()
        self._transport = transport
        self._sleep = sleep
        # The last parsed response, so a caller can report token usage without another call.
        self.last_result = None

    @property
    def api_key(self) -> str:
        key = self._api_key or resolve_provider_value("OPENROUTER_API_KEY")
        if not key.strip():
            raise OpenRouterKeyError(
                "OPENROUTER_API_KEY is not set. Add it to the backend .env file or to "
                "Settings > API Keys & Secrets; Gemini and the other keys are never used "
                "as a fallback."
            )
        return key.strip()

    @property
    def model(self) -> str:
        return self._model or resolve_provider_value("OPENROUTER_MODEL_ADS") or DEFAULT_MODEL

    def build_payload(self, messages: Sequence[dict[str, Any]]) -> dict[str, Any]:
        """The exact request body (exported so a test can assert it)."""
        return {
            "model": self.model,
            "messages": _validate_messages(messages),
            "max_tokens": self.max_tokens,
            "temperature": self.temperature,
            "reasoning": {"effort": "low", "exclude": True},
        }

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            "X-Title": "Cosmetics.lk Media Team",
        }


    async def complete(
        self, messages: Sequence[dict[str, Any]], *, stage: str = "openrouter"
    ) -> OpenRouterResult:
        """One chat completion. Retries 429/5xx with backoff, then raises."""
        payload = self.build_payload(messages)
        headers = self._headers()
        attempts = len(RETRY_BACKOFF_SEC) + 1
        last_status: int | None = None
        last_detail = ""

        async with httpx.AsyncClient(
            timeout=self.timeout_sec, transport=self._transport
        ) as client:
            for attempt in range(attempts):
                try:
                    response = await client.post(API_URL, json=payload, headers=headers)
                except httpx.HTTPError as exc:
                    last_detail = type(exc).__name__
                    if attempt + 1 >= attempts:
                        break
                    logger.warning(
                        "OpenRouter transport error (%s, attempt=%d/%d); retrying",
                        last_detail, attempt + 1, attempts,
                    )
                    await self._sleep(RETRY_BACKOFF_SEC[attempt])
                    continue

                last_status = response.status_code
                if response.status_code in RETRYABLE_STATUS:
                    last_detail = f"http_{response.status_code}"
                    if attempt + 1 >= attempts:
                        break
                    logger.warning(
                        "OpenRouter retryable status (%d, attempt=%d/%d); retrying",
                        response.status_code, attempt + 1, attempts,
                    )
                    await self._sleep(RETRY_BACKOFF_SEC[attempt])
                    continue
                if response.status_code >= 400:
                    raise OpenRouterError(
                        f"OpenRouter call failed with HTTP {response.status_code}: "
                        f"{_error_message(response)}"
                    )
                result = self._parse_response(response.json())
                self.last_result = result
                self._record_usage(result, stage)
                if not result.content.strip():
                    raise OpenRouterEmptyContentError(
                        "OpenRouter returned empty message content "
                        f"(finish_reason={result.finish_reason!r}); raise max_tokens "
                        "or inspect the response, do not treat it as an empty answer"
                    )
                return result

        raise OpenRouterError(
            f"OpenRouter call failed after {attempts} attempts "
            f"(last_status={last_status}, last_detail={last_detail or 'none'})"
        )


    async def ask(
        self, prompt: str, *, system: str | None = None, stage: str = "openrouter"
    ) -> str:
        """Convenience wrapper for one text prompt; returns the answer text."""
        messages: list[dict[str, str]] = []
        if system:
            messages.append({"role": "system", "content": system})
        messages.append({"role": "user", "content": prompt})
        result = await self.complete(messages, stage=stage)
        return result.content

    async def ask_json(
        self,
        prompt: str,
        schema: type[BaseModel],
        *,
        system: str | None = None,
        stage: str = "openrouter",
    ) -> BaseModel:
        """Ask for JSON only and return it validated by ``schema``.

        ``response_format`` is deliberately not sent: the configured model does not
        support structured outputs (checked on 2026-11-04), so the instruction is in
        the prompt, the fences are stripped and Pydantic validates the result.
        """
        instruction = (
            f"{system}\n\n{JSON_ONLY_INSTRUCTION}" if system else JSON_ONLY_INSTRUCTION
        )
        result = await self.complete(
            [
                {"role": "system", "content": instruction},
                {"role": "user", "content": prompt},
            ],
            stage=stage,
        )
        payload = parse_json_content(result.content)
        try:
            return schema.model_validate(payload)
        except ValidationError as exc:
            raise OpenRouterJSONError(
                f"OpenRouter JSON did not match {schema.__name__}: "
                f"{exc.error_count()} validation error(s)"
            ) from exc


    # ------------------------------------------------------------------ #
    # internals
    # ------------------------------------------------------------------ #
    def _parse_response(self, body: dict[str, Any]) -> OpenRouterResult:
        choices = body.get("choices") or []
        if not choices:
            raise OpenRouterError("OpenRouter response had no choices")
        choice = choices[0] or {}
        message = choice.get("message") or {}
        usage = body.get("usage") or {}
        details = usage.get("completion_tokens_details") or {}
        cost = usage.get("cost")
        return OpenRouterResult(
            content=message.get("content") or "",
            model=str(body.get("model") or self.model),
            finish_reason=choice.get("finish_reason"),
            input_tokens=int(usage.get("prompt_tokens") or 0),
            output_tokens=int(usage.get("completion_tokens") or 0),
            reasoning_tokens=int(details.get("reasoning_tokens") or 0),
            cost_usd=float(cost) if isinstance(cost, (int, float)) else None,
            raw=body,
        )

    def _record_usage(self, result: OpenRouterResult, stage: str) -> None:
        """One usage_events row per call, counted even when the call is free.

        A free variant reports cost 0, so the daily budget guard is never blocked by
        these calls, but the tokens are still on the ledger.
        """
        try:
            self.cost_router.log_usage(
                None,
                "openrouter",
                result.model,
                input_tokens=result.input_tokens,
                output_tokens=result.output_tokens,
                stage=stage,
                cost_usd=result.cost_usd,
            )
        except Exception as exc:  # the ledger must never break the call
            logger.warning("OpenRouter usage logging skipped: %s", type(exc).__name__)


def _error_message(response: httpx.Response) -> str:
    """The provider message only: never the request headers or the key."""
    try:
        body = response.json()
    except ValueError:
        return response.text[:200]
    error = body.get("error") if isinstance(body, dict) else None
    if isinstance(error, dict):
        return str(error.get("message") or error.get("code") or "error")[:200]
    return str(error or "error")[:200]

