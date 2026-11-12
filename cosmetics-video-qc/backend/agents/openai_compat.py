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


def _assistant_text(body: dict) -> str:
    try:
        message = body["choices"][0]["message"]
    except (KeyError, IndexError, TypeError) as exc:
        raise ProviderResponseError("provider response has no choices[0].message") from exc
    content = message.get("content")
    if isinstance(content, list):
        content = "".join(
            str(part.get("text", "")) for part in content if isinstance(part, dict)
        )
    text = str(content or "").strip()
    if not text:
        raise ProviderResponseError("provider returned empty assistant text")
    return text


def _unsupported_input(status: int, body: str) -> bool:
    if status not in {400, 404, 415, 422}:
        return False
    lowered = body.lower()
    return any(word in lowered for word in ("audio", "video", "unsupported", "not supported"))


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
    """Send one chat-completions request and return the assistant text."""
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
                if _unsupported_input(response.status_code, body):
                    raise ProviderCapabilityError(response.status_code, body)
                error = ProviderHTTPError(response.status_code, body)
                if response.status_code in RETRYABLE_STATUS and attempt < ATTEMPTS - 1:
                    last_error = error
                    time.sleep(RETRY_BACKOFF_SEC[attempt])
                    continue
                raise error
            return _assistant_text(response.json())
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
