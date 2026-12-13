"""
agents/base.py

Shared Gemini call wrapper used by classifier.py, visual.py, audio.py, brand.py.

Two things stacked together:
1. Sequential execution lock (spec 02 "Execution model" decision) — only one
   Gemini call in flight at a time. This is about not blowing past the
   per-project RPM safely, not about going parallel.
2. Per-call retry — on a 429 / 5xx / quota error the same call is retried with
   backoff, instead of failing the pipeline outright.

P4.1: there is ONE Gemini key (``GEMINI_API_KEY_VIDEO``, see
``config/api_keys.py``). The old five-account pool and its rotation are gone;
``GEMINI_KEY.get_key()`` raises a clear error naming the variable when it is
missing.
"""

import hashlib
import json
import logging
import os
import re
import threading
import time
from pathlib import Path
from typing import Callable

from google import genai
from google.genai import types

from config.api_keys import GEMINI_KEY
from config.env_numbers import env_int

_GEMINI_LOCK = threading.Lock()
_OCR_GEMINI_SEMAPHORE = threading.BoundedSemaphore(env_int("OCR_PARALLEL", 3, minimum=1))
logger = logging.getLogger("agents.base")


def _gemini_gate(stage: str | None):
    return _OCR_GEMINI_SEMAPHORE if stage == "ocr" else _GEMINI_LOCK

DEFAULT_MODEL = "gemini-3.1-pro-preview"
# The one endpoint every analysis call uses. Recorded in the run audit so a stage
# can state where it went instead of leaving the reader to guess.
GEMINI_ENDPOINT = "generativelanguage.googleapis.com"
DEFAULT_EMBEDDING_MODEL = "gemini-embedding-001"

# Per-stage overrides fall back to GEMINI_MODEL. Set e.g. GEMINI_MODEL_JUDGE to
# move one stage to a cheaper model without touching code. A tuple lists the
# fallback chain for that stage (first set variable wins).
STAGE_MODEL_ENV = {
    "vision": "GEMINI_MODEL_VISION",
    "events": ("GEMINI_MODEL_EVENTS", "GEMINI_MODEL_VISION"),
    "judge": "GEMINI_MODEL_JUDGE",
    "transcribe": "GEMINI_MODEL_TRANSCRIBE",
    "narrative": "GEMINI_MODEL_NARRATIVE",
    # P5 TEXT Part 2: the on-screen text (OCR) sensor.
    "ocr": "GEMINI_MODEL_OCR",
}


STAGE_MODEL_DEFAULT = {}

MAX_ATTEMPTS = 3  # one key: three tries total, never a second account
# Transient failures (429 / 500 / 503) get 3 attempts total with 2 s then 6 s
# backoff. Every other error keeps the previous behaviour.
RETRYABLE_ATTEMPTS = 3
RETRY_BACKOFF_SEC = (2.0, 6.0)
RETRYABLE_HTTP_STATUS = {429, 500, 503}

# P18: the Gemini SDK was created without any HTTP timeout, so one stalled TLS read froze
# the whole competitor scan (py-spy showed SSLSocket.read under generate_content). Every
# Gemini call is now bounded, and the caller-side deadline is a second safety net.
# RUN 11b: a blank .env line means "use the default", not "crash at import".
GEMINI_HTTP_TIMEOUT_MS = env_int("GEMINI_HTTP_TIMEOUT_MS", 60000, minimum=1)


class GeminiStallError(RuntimeError):
    """A Gemini call exceeded its deadline. Carries the model and seconds, never the key."""

    def __init__(self, model_name: str, seconds: float):
        self.model_name = model_name
        self.seconds = seconds
        super().__init__(f"Gemini call stalled: model={model_name} after {seconds:.0f}s")


def _gemini_client(api_key: str, timeout_ms: int | None = None):
    """A genai client whose HTTP calls cannot hang. Older SDK builds fall back gracefully."""
    try:
        return genai.Client(
            api_key=api_key,
            http_options=types.HttpOptions(timeout=timeout_ms or GEMINI_HTTP_TIMEOUT_MS),
        )
    except TypeError:
        return genai.Client(api_key=api_key)


def _gemini_with_deadline(fn, model_name: str, deadline_ms: int):
    """Run ``fn`` in a daemon thread; raise GeminiStallError instead of hanging."""
    outcome: dict = {}

    def work():
        try:
            outcome["value"] = fn()
        except BaseException as exc:  # noqa: BLE001 - re-raised in the caller
            outcome["error"] = exc

    worker = threading.Thread(target=work, name="gemini-call", daemon=True)
    worker.start()
    worker.join(max(1.0, deadline_ms / 1000.0 + 2.0))  # HTTP timeout + a small grace
    if worker.is_alive():
        raise GeminiStallError(model_name, deadline_ms / 1000.0 + 2.0)
    if "error" in outcome:
        raise outcome["error"]
    return outcome.get("value")


def http_status(exc: BaseException) -> int | None:
    """Best-effort HTTP status from an SDK exception (never the body or the key)."""
    for attr in ("code", "status_code", "http_status"):
        value = getattr(exc, attr, None)
        if isinstance(value, int):
            return value
    response = getattr(exc, "response", None)
    status = getattr(response, "status_code", None)
    return status if isinstance(status, int) else None


def _is_retryable(exc: BaseException) -> bool:
    status = http_status(exc)
    if status in RETRYABLE_HTTP_STATUS:
        return True
    message = str(exc)
    return any(marker in message for marker in ("429", "500", "503", "ServiceUnavailable", "InternalServerError"))


def _retry_backoff(attempt: int) -> float:
    """2 s after the first failure, 6 s after the second, then no more waiting."""
    return RETRY_BACKOFF_SEC[attempt] if attempt < len(RETRY_BACKOFF_SEC) else 0.0

_usage_sink: Callable[[str, int, int, str | None], None] | None = None
# P3.3 B2 (A8): the orchestrator registers a sink that receives the prompt text
# actually sent, so the saved report can carry a prompt version per stage.
_prompt_sink: Callable[[str], None] | None = None


class GeminiExhaustedError(RuntimeError):
    """Raised when every configured Gemini account is out of quota."""


class QuotaExhausted(GeminiExhaustedError):
    """The Gemini project cannot serve any more calls (402 / 429 RESOURCE_EXHAUSTED).

    P21: a caption batch must stop at once instead of retrying every row and turning the
    failures into labels. Subclasses ``GeminiExhaustedError`` so existing callers that
    catch that type keep working.
    """

    def __init__(self, model_name: str | None = None, status: int | None = None):
        self.model_name = model_name
        self.status = status
        detail = f" http_status={status}" if status else ""
        super().__init__(
            f"Gemini capacity exhausted (quota/auth) for {model_name or 'unknown model'}{detail}; "
            "stop the batch and top up the project or fix the key."
        )


def _is_quota_exhausted(exc: BaseException) -> bool:
    """True for a quota/auth refusal that no retry can fix (never reads the key)."""
    status = http_status(exc)
    if status in (401, 402, 403):
        return True
    message = str(exc).lower()
    if "prepayment credits are depleted" in message:
        return True
    if "resource_exhausted" in message and any(
        marker in message for marker in ("quota", "credit", "billing", "prepayment")
    ):
        return True
    return "402" in message and any(marker in message for marker in ("resource_exhausted", "credit", "billing"))


class GeminiResponseError(RuntimeError):
    """Raised when Gemini calls fail due to unparseable JSON or non-quota responses after exhausting retries."""


class GeminiVideoError(RuntimeError):
    """Raised when a video cannot be uploaded to, or used with, the Gemini Files API."""


# Gemini samples video frames itself; 24 fps is the documented hard cap.
VIDEO_FPS_ENV = "GEMINI_VIDEO_FPS"
VIDEO_FPS_MAX = 24.0
UPLOAD_TIMEOUT_SEC = 120.0
UPLOAD_POLL_SEC = 2.0

_VIDEO_MIME_BY_SUFFIX = {
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
    ".avi": "video/avi",
    ".mkv": "video/x-matroska",
}


def set_usage_sink(sink: Callable[[str, int, int, str | None], None] | None) -> None:
    """Register a callback(model, input_tokens, output_tokens) fed from usage_metadata."""
    global _usage_sink
    _usage_sink = sink


def set_prompt_sink(sink: Callable[[str], None] | None) -> None:
    """Register a callback(prompt) fed with the prompt text actually sent (A8)."""
    global _prompt_sink
    _prompt_sink = sink


def prompt_version(prompt: str) -> str:
    """First 8 hex characters of the sha256 of the prompt text actually sent (A8)."""
    return hashlib.sha256(str(prompt or "").encode("utf-8")).hexdigest()[:8]


def resolve_model(stage: str | None = None) -> str:
    """Model for a stage: GEMINI_MODEL_<STAGE> -> stage default -> GEMINI_MODEL -> default."""
    if stage:
        env_names = STAGE_MODEL_ENV.get(stage)
        if isinstance(env_names, str):
            env_names = (env_names,)
        for env_name in env_names or ():
            override = (os.getenv(env_name) or "").strip()
            if override:
                return override
        if STAGE_MODEL_DEFAULT.get(stage):
            return STAGE_MODEL_DEFAULT[stage]
    return (os.getenv("GEMINI_MODEL") or "").strip() or DEFAULT_MODEL


def resolve_video_fps() -> float | None:
    """Optional GEMINI_VIDEO_FPS override; None means Google's default sampling."""
    raw = (os.getenv(VIDEO_FPS_ENV) or "").strip()
    if not raw:
        return None
    try:
        fps = float(raw)
    except ValueError as exc:
        raise ValueError(f"{VIDEO_FPS_ENV} must be a number, got {raw!r}") from exc
    if not 0 < fps <= VIDEO_FPS_MAX:
        raise ValueError(f"{VIDEO_FPS_ENV} must be > 0 and <= {VIDEO_FPS_MAX:g} (Gemini caps video fps at 24)")
    return fps


def _video_mime_type(path: Path) -> str:
    return _VIDEO_MIME_BY_SUFFIX.get(path.suffix.lower(), "video/mp4")


def upload_video(video_path: str) -> types.File:
    """Upload a video to the Gemini Files API and wait until it is ACTIVE.

    Fails closed (GeminiVideoError) on a missing file, a FAILED state or after
    UPLOAD_TIMEOUT_SEC. Callers fall back to the keyframe path on failure.
    """
    path = Path(video_path)
    if not path.exists():
        raise GeminiVideoError(f"Video file not found: {path.name}")

    client = _gemini_client(GEMINI_KEY.get_key())
    try:
        # Pass an open file, not the path: the SDK puts a path's file name into an HTTP header,
        # which fails for names with an apostrophe or emoji (UnicodeEncodeError: 'ascii').
        with path.open("rb") as handle:
            uploaded = client.files.upload(
                file=handle,
                config=types.UploadFileConfig(
                    mime_type=_video_mime_type(path),
                    display_name=path.name,
                ),
            )
    except Exception as exc:
        raise GeminiVideoError(f"Files API upload failed: {type(exc).__name__}: {exc}") from exc

    name = getattr(uploaded, "name", None)
    if not name:
        raise GeminiVideoError("Files API upload returned no file name")

    deadline = time.monotonic() + UPLOAD_TIMEOUT_SEC
    ref = uploaded
    while True:
        state = getattr(ref, "state", None)
        state_name = str(getattr(state, "name", state) or "").upper()
        if state_name == "ACTIVE":
            return ref
        if state_name == "FAILED":
            raise GeminiVideoError("Gemini rejected the uploaded video (state=FAILED)")
        if time.monotonic() >= deadline:
            raise GeminiVideoError(
                f"Timed out after {UPLOAD_TIMEOUT_SEC:.0f}s waiting for the uploaded video to become ACTIVE"
            )
        time.sleep(UPLOAD_POLL_SEC)
        try:
            ref = client.files.get(name=name)
        except Exception as exc:
            raise GeminiVideoError(f"Files API status check failed: {type(exc).__name__}: {exc}") from exc


def delete_video(file_ref) -> bool:
    """Delete an uploaded file. Never raises: it is called from a finally block."""
    name = getattr(file_ref, "name", None)
    if not name:
        return False
    try:
        client = _gemini_client(GEMINI_KEY.get_key())
        client.files.delete(name=name)
        return True
    except Exception as exc:
        logger.warning("Gemini file delete failed: %s", type(exc).__name__)
        return False


def video_part(file_ref) -> types.Part:
    """Build the types.Part for an uploaded video (optionally with GEMINI_VIDEO_FPS)."""
    uri = getattr(file_ref, "uri", None)
    if not uri:
        raise GeminiVideoError("Uploaded file reference has no uri")
    part = types.Part.from_uri(
        file_uri=uri,
        mime_type=getattr(file_ref, "mime_type", None) or "video/mp4",
    )
    fps = resolve_video_fps()
    if fps is not None:
        part.video_metadata = types.VideoMetadata(fps=fps)
    return part


def _as_video_part(video) -> types.Part:
    if isinstance(video, types.Part):
        return video
    if hasattr(video, "uri"):
        return video_part(video)
    raise TypeError("video must be a types.Part or an uploaded file reference")


def _stage_name(stage: str | None) -> str | None:
    """The stage label recorded in the ledger; None stays None (no invention)."""
    return str(stage) if stage else None


def _record_usage(
    model: str, response, fallback_text: str | None = None,
    usage_out: dict | None = None,
    stage: str | None = None,
) -> tuple[int, int, int, int]:
    """Feed the usage sink and return (input, output, thoughts, total) tokens.

    RUN 5 / Step 3: the stage is passed through, so the ledger row records WHICH
    stage spent the tokens. Before this every row had ``stage = NULL`` and the run
    audit had to guess, which is how ``gemini-4-argon`` was attributed to the wrong
    stage.
    """
    usage = getattr(response, "usage_metadata", None)
    input_tokens = int(getattr(usage, "prompt_token_count", 0) or 0)
    output_tokens = int(getattr(usage, "candidates_token_count", 0) or 0)
    thoughts_tokens = int(getattr(usage, "thoughts_token_count", 0) or 0)
    total_tokens = int(getattr(usage, "total_token_count", 0) or 0)
    if usage is None and fallback_text:
        # EmbedContentResponse carries no usage_metadata; estimate at ~4 chars/token.
        input_tokens = max(1, len(fallback_text) // 4)
    video_tokens = 0
    for detail in getattr(usage, "prompt_tokens_details", None) or []:
        if "VIDEO" in str(getattr(detail, "modality", "") or "").upper():
            video_tokens += int(getattr(detail, "token_count", 0) or 0)
    if video_tokens:
        # Video tokens are part of prompt_token_count, so the cost ledger already
        # prices them; log them so a video-heavy job is easy to spot.
        logger.info(
            "Gemini usage: model=%s video_tokens=%d input_tokens=%d output_tokens=%d",
            model, video_tokens, input_tokens, output_tokens,
        )
    if _usage_sink is not None:
        try:
            # The ledger prices output and thinking at the output rate.
            _usage_sink(model, input_tokens, output_tokens + thoughts_tokens, stage)
        except Exception:
            pass
    return input_tokens, output_tokens, thoughts_tokens, total_tokens


def _looks_like_daily_quota_error(msg: str) -> bool:
    msg = msg.lower()
    return "per day" in msg or "daily" in msg or "resourceexhausted" in msg and "day" in msg


def _looks_like_rate_limit(msg: str) -> bool:
    msg = msg.lower()
    return "429" in msg or "rate" in msg or "quota" in msg or "resourceexhausted" in msg


def _looks_like_schema_rejection(msg: str) -> bool:
    """True when the model/API refused the response_schema itself (not a rate limit).

    P5 TEXT Part 2: a rejection is answered by falling back to the JSON-only
    prompt, so a model without structured output still works.
    """
    lowered = msg.lower()
    if _looks_like_rate_limit(lowered) or "quota" in lowered:
        return False
    markers = (
        "response_schema", "response schema", "response_json_schema",
        "invalid_argument", "invalid argument", "unsupported", "not supported",
        "schema", "400",
    )
    return any(marker in lowered for marker in markers)


def _strip_json_fence(text: str) -> str:
    text = text.strip()
    text = re.sub(r"^```(?:json)?\s*", "", text)
    text = re.sub(r"\s*```$", "", text)
    return text


def _json_config(
    schema: dict | None = None,
    thinking_level: str | None = None,
) -> types.GenerateContentConfig:
    """JSON-only config; ``schema`` asks for structured output (P5 TEXT Part 2).

    Structured output is supported by the models we use (see the docs); when a
    model rejects the schema the caller falls back to the JSON-only prompt.
    ``thinking_level`` (P5 TEXT Part 2, optional) is only set when a caller asks for
    it, so every existing stage keeps exactly the behaviour it had.
    """
    if schema is None and thinking_level is None:
        return types.GenerateContentConfig(response_mime_type="application/json")
    kwargs: dict = {"response_mime_type": "application/json"}
    if schema is not None:
        kwargs["response_schema"] = schema
    if thinking_level is not None:
        kwargs["thinking_config"] = types.ThinkingConfig(thinking_level=thinking_level)
    return types.GenerateContentConfig(**kwargs)


def _response_text(response) -> str | None:
    try:
        text = response.text
    except Exception:
        return None
    return text if isinstance(text, str) and text.strip() else None



def _sleep(seconds: float, timing_out: dict | None = None) -> None:
    """Sleep between attempts, and count it when a caller asked for timings."""
    if timing_out is not None:
        timing_out["retry_sec"] = round(timing_out.get("retry_sec", 0.0) + seconds, 3)
    time.sleep(seconds)


def provider_label(model_name: str) -> str:
    """The provider and model a call actually uses, for error messages.

    There is exactly one provider now: the Gemini API. Naming both the provider and
    the endpoint here means a failure can never claim a model that was not the one
    called (the pre-Run-4 Command Code adapter did exactly that).
    """
    return f"provider=Gemini endpoint=generativelanguage.googleapis.com model={model_name}"


def call_gemini(
    prompt: str,
    images: list | None = None,
    video=None,
    model_name: str | None = None,
    stage: str | None = None,
    usage_stage: str | None = None,
    response_schema: dict | None = None,
    usage_out: dict | None = None,
    thinking_level: str | None = None,
    timing_out: dict | None = None,
    timeout_ms: int | None = None,
) -> dict:
    """
    Sends a text (+ optional whole video, + optional PIL image list) prompt to
    Gemini and returns parsed JSON. Every attempt uses the single
    GEMINI_API_KEY_VIDEO key (P4.1; the old 1..5 rotation is gone) and a
    rate-limit/quota error is retried with backoff. Raises
    MissingProviderKeyError when the key is not configured,
    GeminiExhaustedError when the key is out of capacity, or
    GeminiResponseError if retries are exhausted without returning valid JSON.

    ``video`` may be a ``types.Part`` (from ``video_part``) or an uploaded file
    reference; when given it is placed first in ``contents``.

    ``response_schema`` (P5 TEXT Part 2, optional) asks the model for structured
    output. A schema the model rejects is not fatal: the call is retried once with
    the JSON-only prompt, so a plain JSON answer still works.

    ``usage_stage`` (optional) labels the usage ledger row without changing model
    resolution: visual/brand keep ``stage="vision"`` and audio keeps no stage,
    while the ledger records ``visual_review`` / ``brand_review`` / ``audio_review``.
    """
    model_name = model_name or resolve_model(stage)
    if _prompt_sink is not None:
        # P3.3 B2 (A8): record the prompt text actually sent (hash only, later).
        _prompt_sink(prompt)
    has_quota_error = False
    has_json_error = False
    schema = response_schema
    attempts = max(MAX_ATTEMPTS, RETRYABLE_ATTEMPTS)
    # P5 TEXT Part 2 diagnostic: optional timing breakdown (lock wait / API / retry).
    if timing_out is not None:
        timing_out.setdefault("lock_wait_sec", 0.0)
        timing_out.setdefault("api_sec", 0.0)
        timing_out.setdefault("retry_sec", 0.0)
        timing_out.setdefault("attempts", 0)
    waited_from = time.perf_counter()
    with _gemini_gate(stage):  # keep non-OCR Gemini calls sequential per spec 02
        if timing_out is not None:
            timing_out["lock_wait_sec"] = round(
                timing_out.get("lock_wait_sec", 0.0) + time.perf_counter() - waited_from, 3,
            )
        for attempt in range(attempts):
            key = GEMINI_KEY.get_key()
            if timing_out is not None:
                timing_out["attempts"] = attempt + 1

            try:
                client = _gemini_client(key, timeout_ms)
                if video is not None:
                    contents = [_as_video_part(video), prompt, *(images or [])]
                else:
                    contents = [prompt, *(images or [])]
                api_started = time.perf_counter()
                response = _gemini_with_deadline(
                    lambda: client.models.generate_content(
                        model=model_name,
                        contents=contents,
                        config=_json_config(schema, thinking_level),
                    ),
                    model_name,
                    timeout_ms or GEMINI_HTTP_TIMEOUT_MS,
                )
                if timing_out is not None:
                    timing_out["api_sec"] = round(
                        timing_out["api_sec"] + time.perf_counter() - api_started, 3,
                    )
                tokens = _record_usage(
                    model_name, response,
                    stage=_stage_name(usage_stage if usage_stage is not None else stage),
                )
                if usage_out is not None:
                    usage_out["input_tokens"] = usage_out.get("input_tokens", 0) + tokens[0]
                    usage_out["output_tokens"] = usage_out.get("output_tokens", 0) + tokens[1]
                    usage_out["thinking_tokens"] = (
                        usage_out.get("thinking_tokens", 0) + tokens[2]
                    )
                    usage_out["total_tokens"] = usage_out.get("total_tokens", 0) + tokens[3]
                text = _response_text(response)
                if text is None:
                    has_json_error = True
                    _sleep(1, timing_out)
                    continue
                return json.loads(_strip_json_fence(text))

            except json.JSONDecodeError:
                has_json_error = True
                # P3.3 A4 instrumentation: make the retry visible in the job log.
                logger.warning(
                    "Gemini returned unparseable JSON (attempt=%d/%d, model=%s); retrying",
                    attempt + 1, attempts, model_name,
                )
                _sleep(1, timing_out)
                continue

            except Exception as e:
                msg = str(e)
                log_stage = _stage_name(usage_stage if usage_stage is not None else stage)
                if _is_quota_exhausted(e):
                    # P21: 402 / 429 RESOURCE_EXHAUSTED cannot be fixed by retrying. Fail
                    # once with a clear type so a caption batch stops instead of spending
                    # the next minute turning every row into a fake "other" label.
                    logger.warning(
                        "Gemini quota/auth exhausted (stage=%s, attempt=%d/%d, %s, http_status=%s, model=%s); not retrying",
                        log_stage, attempt + 1, attempts, type(e).__name__, http_status(e), model_name,
                    )
                    raise QuotaExhausted(model_name, http_status(e)) from e
                if isinstance(e, GeminiStallError):
                    # P18: a stalled call is not a transient blip; three 60 s hangs in a row
                    # would freeze a 20-post account for 3 minutes. Fail fast so the caller
                    # records the failure (and the post stays saved, unclassified).
                    logger.warning("Gemini call stalled (stage=%s, %s, model=%s); not retrying", log_stage, type(e).__name__, model_name)
                    raise
                if schema is not None and _looks_like_schema_rejection(msg):
                    # P5 TEXT Part 2: the model does not take this schema; ask for
                    # plain JSON instead (the prompt still demands JSON only).
                    logger.warning(
                        "Gemini rejected the response_schema (stage=%s, %s, http_status=%s, model=%s); "
                        "falling back to a JSON-only prompt",
                        log_stage, type(e).__name__, http_status(e), model_name,
                    )
                    schema = None
                    continue
                # P3.3 A4 instrumentation: exception class, HTTP status and the
                # backoff actually slept. Never the key itself.
                if _looks_like_daily_quota_error(msg):
                    has_quota_error = True
                    logger.warning(
                        "Gemini daily quota exhausted (stage=%s, %s, http_status=%s, attempt=%d/%d, "
                        "key=%s); backoff=%.1fs",
                        log_stage, type(e).__name__, http_status(e), attempt + 1, attempts,
                        GEMINI_KEY.variable, _retry_backoff(attempt),
                    )
                    GEMINI_KEY.mark_daily_exhausted(key)
                    _sleep(_retry_backoff(attempt), timing_out)
                elif _looks_like_rate_limit(msg):
                    has_quota_error = True
                    logger.warning(
                        "Gemini rate limited (stage=%s, %s, http_status=%s, attempt=%d/%d, key=%s); "
                        "backoff=%.1fs",
                        log_stage, type(e).__name__, http_status(e), attempt + 1, attempts,
                        GEMINI_KEY.variable, _retry_backoff(attempt),
                    )
                    GEMINI_KEY.mark_rate_limited(key)
                    _sleep(_retry_backoff(attempt), timing_out)
                elif _is_retryable(e):
                    logger.warning(
                        "Gemini transient error (stage=%s, %s, http_status=%s, attempt=%d/%d); backoff=%.1fs",
                        log_stage, type(e).__name__, http_status(e), attempt + 1, attempts,
                        _retry_backoff(attempt),
                    )
                    _sleep(_retry_backoff(attempt), timing_out)
                else:
                    _sleep(1, timing_out)
                continue

        if has_quota_error:
            raise GeminiExhaustedError(
                f"Gemini capacity exhausted for {GEMINI_KEY.variable} "
                f"({provider_label(model_name)})."
            )
        if has_json_error:
            raise GeminiResponseError(
                f"Gemini failed to return valid JSON after retries ({provider_label(model_name)})."
            )
        raise GeminiResponseError(
            f"Gemini call failed after exhausting retry attempts ({provider_label(model_name)})."
        )


def call_gemini_embedding(
    text: str,
    model_name: str | None = None,
    output_dimensionality: int = 768
) -> list[float]:
    model_name = (model_name or (os.getenv("GEMINI_EMBEDDING_MODEL") or "").strip()
                  or DEFAULT_EMBEDDING_MODEL)
    model_name = model_name.replace("models/", "")
    last_error = None

    if not text or not text.strip():
        return [0.0] * output_dimensionality

    with _GEMINI_LOCK:
        for attempt in range(MAX_ATTEMPTS):
            key = GEMINI_KEY.get_key()

            try:
                client = _gemini_client(key)
                response = client.models.embed_content(
                    model=model_name,
                    contents=text,
                    config=types.EmbedContentConfig(output_dimensionality=output_dimensionality),
                )
                # RUN 5m: label the embedding call. It recorded stage=None, so the
                # intelligence stage could not report the embedding model it used.
                _record_usage(model_name, response, fallback_text=text, stage="intelligence")

                embeddings = getattr(response, "embeddings", None) or []
                vec = list(getattr(embeddings[0], "values", None) or []) if embeddings else []

                if len(vec) > output_dimensionality:
                    vec = vec[:output_dimensionality]
                elif len(vec) < output_dimensionality and vec:
                    vec = vec + [0.0] * (output_dimensionality - len(vec))
                elif not vec:
                    vec = [0.0] * output_dimensionality

                return [float(x) for x in vec]

            except Exception as e:
                msg = str(e)
                if _looks_like_daily_quota_error(msg):
                    GEMINI_KEY.mark_daily_exhausted(key)
                elif _looks_like_rate_limit(msg):
                    GEMINI_KEY.mark_rate_limited(key)
                else:
                    time.sleep(1)
                last_error = e
                continue

    raise GeminiExhaustedError(
        f"Gemini embeddings failed for {GEMINI_KEY.variable} (out of quota or repeated errors). "
        f"Last error: {last_error}"
    )

