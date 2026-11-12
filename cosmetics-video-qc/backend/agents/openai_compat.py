"""Minimal OpenAI-compatible adapter for the temporary Command Code provider.

Uses ``httpx`` only (already a backend dependency). It sends
``POST {base_url}/chat/completions`` with text plus base64 image parts, and
returns the assistant text exactly as the existing call sites expect.

No Files API, no key logging, no dependency added. Retries 429/500/503 three
times with the same 2 s / 6 s backoff as ``agents/base.py``.
"""

from __future__ import annotations

import base64
import io
import os
import time

import httpx

from config.api_keys import COMMANDCODE_KEY
from config.llm_provider import commandcode_base_url, commandcode_model

RETRYABLE_STATUS = {429, 500, 503}
RETRY_BACKOFF_SEC = (2.0, 6.0)
ATTEMPTS = 3


class ProviderHTTPError(RuntimeError):
    """A non-2xx provider response. Carries only the status and a short message."""

    def __init__(self, status_code: int, message: str):
        self.status_code = status_code
        super().__init__(f"provider HTTP {status_code}: {message[:300]}")


class ProviderCapabilityError(ProviderHTTPError):
    """The provider rejected an input type (for example audio or video)."""


class ProviderTimeoutError(RuntimeError):
    """The provider call exceeded GEMINI_HTTP_TIMEOUT_MS."""


class ProviderResponseError(RuntimeError):
    """The provider returned a 2xx response without usable assistant text."""


def _timeout_ms() -> int:
    try:
        return int(os.getenv("GEMINI_HTTP_TIMEOUT_MS", "60000"))
    except ValueError:
        return 60000


def _image_data_url(image) -> str:
    """Accept a PIL image, bytes or a path and return a PNG data URL."""
    if hasattr(image, "save"):
        buffer = io.BytesIO()
        image.convert("RGB").save(buffer, format="PNG")
        payload = buffer.getvalue()
    elif isinstance(image, (bytes, bytearray)):
        payload = bytes(image)
    elif isinstance(image, (str, os.PathLike)):
        with open(image, "rb") as handle:
            payload = handle.read()
    else:
        raise TypeError(f"unsupported image type: {type(image).__name__}")
    return "data:image/png;base64," + base64.b64encode(payload).decode("ascii")


def _file_data_url(path: str, mime_type: str) -> str:
    with open(path, "rb") as handle:
        payload = handle.read()
    return f"data:{mime_type};base64," + base64.b64encode(payload).decode("ascii")


def _content_parts(prompt: str, images, audio_path: str | None, video_path: str | None) -> list[dict]:
    parts = [{"type": "text", "text": prompt}]
    for image in images or []:
        parts.append({"type": "image_url", "image_url": {"url": _image_data_url(image)}})
    if audio_path:
        suffix = os.path.splitext(str(audio_path))[1].lower().lstrip(".") or "wav"
        if suffix not in {"wav", "mp3", "m4a", "webm"}:
            suffix = "wav"
        parts.append({
            "type": "input_audio",
            "input_audio": {"data": _file_data_url(str(audio_path), f"audio/{suffix}").split(",", 1)[1], "format": suffix},
        })
    if video_path:
        suffix = os.path.splitext(str(video_path))[1].lower().lstrip(".") or "mp4"
        parts.append({
            "type": "video_url",
            "video_url": {"url": _file_data_url(str(video_path), f"video/{suffix}")},
        })
    return parts


def _response_field_names(response) -> list[str]:
    """Top-level JSON field names only; never any values or bodies."""
    try:
        payload = response.json()
    except Exception:
        return []
    return sorted(payload.keys()) if isinstance(payload, dict) else []


def _usage_meta(body: dict) -> dict:
    usage = body.get("usage") if isinstance(body.get("usage"), dict) else {}
    details = usage.get("completion_tokens_details")
    reasoning = usage.get("reasoning_tokens")
    if reasoning is None and isinstance(details, dict):
        reasoning = details.get("reasoning_tokens")
    return {
        "prompt_tokens": usage.get("prompt_tokens"),
        "completion_tokens": usage.get("completion_tokens"),
        "reasoning_tokens": reasoning,
    }


def _empty_text_error(meta: dict) -> ProviderResponseError:
    parts = ["provider returned empty assistant text"]
    if meta.get("finish_reason") is not None:
        parts.append(f"finish_reason={meta['finish_reason']}")
    if meta.get("completion_tokens") is not None:
        parts.append(f"completion_tokens={meta['completion_tokens']}")
    if meta.get("reasoning_tokens") is not None:
        parts.append(f"reasoning_tokens={meta['reasoning_tokens']}")
    return ProviderResponseError(", ".join(parts))


def _assistant_text_with_meta(body: dict, status: int) -> tuple[str, dict]:
    response_fields = sorted(body.keys()) if isinstance(body, dict) else []
    try:
        message = body["choices"][0]["message"]
    except (KeyError, IndexError, TypeError) as exc:
        error = ProviderResponseError("provider response has no choices[0].message")
        error.meta = {"http_status": status, "response_fields": response_fields}
        raise error from exc
    message_fields = sorted(message.keys()) if isinstance(message, dict) else []
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, list):
        content = "".join(
            str(part.get("text", "")) for part in content if isinstance(part, dict)
        )
    text = str(content or "").strip()
    meta = {
        "http_status": status,
        "finish_reason": body["choices"][0].get("finish_reason"),
        "content_length": len(text),
        "response_fields": response_fields,
        "message_fields": message_fields,
        # Report only that a separate reasoning field exists; never use its value.
        "has_reasoning_field": any(
            "reason" in name.lower() or "thinking" in name.lower()
            for name in message_fields
        ),
        **_usage_meta(body),
    }
    if not text:
        error = _empty_text_error(meta)
        error.meta = meta
        raise error
    return text, meta


def _unsupported_input(status: int, body: str) -> bool:
    if status not in {400, 404, 415, 422}:
        return False
    lowered = body.lower()
    return any(word in lowered for word in ("audio", "video", "unsupported", "not supported"))


def chat_completion_with_meta(
    prompt: str,
    *,
    images=None,
    audio_path: str | None = None,
    video_path: str | None = None,
    model_name: str | None = None,
    timeout_ms: int | None = None,
    max_tokens: int | None = None,
) -> tuple[str, dict]:
    """Send one chat-completions request and return (assistant text, metadata)."""
    key = COMMANDCODE_KEY.get_key()  # raises MissingProviderKeyError naming the variable
    url = f"{commandcode_base_url()}/chat/completions"
    payload = {
        "model": model_name or commandcode_model(),
        "messages": [{"role": "user", "content": _content_parts(prompt, images, audio_path, video_path)}],
    }
    if max_tokens is not None:
        payload["max_tokens"] = int(max_tokens)
    timeout = httpx.Timeout((timeout_ms or _timeout_ms()) / 1000.0)

    last_error: Exception | None = None
    for attempt in range(ATTEMPTS):
        try:
            with httpx.Client(timeout=timeout) as client:
                response = client.post(
                    url,
                    headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                    json=payload,
                )
            if response.status_code >= 400:
                body = response.text or ""
                meta = {
                    "http_status": response.status_code,
                    "response_fields": _response_field_names(response),
                }
                if _unsupported_input(response.status_code, body):
                    error = ProviderCapabilityError(response.status_code, body)
                    error.meta = meta
                    raise error
                error = ProviderHTTPError(response.status_code, body)
                error.meta = meta
                if response.status_code in RETRYABLE_STATUS and attempt < ATTEMPTS - 1:
                    last_error = error
                    time.sleep(RETRY_BACKOFF_SEC[attempt])
                    continue
                raise error
            return _assistant_text_with_meta(response.json(), response.status_code)
        except ProviderHTTPError:
            raise
        except httpx.TimeoutException as exc:
            last_error = ProviderTimeoutError(f"provider call timed out after {timeout.read}s")
            if attempt < ATTEMPTS - 1:
                time.sleep(RETRY_BACKOFF_SEC[attempt])
                continue
            raise last_error from exc
        except httpx.HTTPError as exc:
            last_error = ProviderTimeoutError(f"provider transport error: {type(exc).__name__}")
            if attempt < ATTEMPTS - 1:
                time.sleep(RETRY_BACKOFF_SEC[attempt])
                continue
            raise last_error from exc

    raise last_error or ProviderResponseError("provider call failed")


def chat_completion(
    prompt: str,
    *,
    images=None,
    audio_path: str | None = None,
    video_path: str | None = None,
    model_name: str | None = None,
    timeout_ms: int | None = None,
    max_tokens: int | None = None,
) -> str:
    """Send one chat-completions request and return only the assistant text."""
    text, _meta = chat_completion_with_meta(
        prompt,
        images=images,
        audio_path=audio_path,
        video_path=video_path,
        model_name=model_name,
        timeout_ms=timeout_ms,
        max_tokens=max_tokens,
    )
    return text
