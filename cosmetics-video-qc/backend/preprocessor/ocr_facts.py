"""preprocessor/ocr_facts.py — on-screen text FACTS from Gemini (P5 TEXT Part 2).

Gemini is a SENSOR here, never a judge:

* this module only reports what is visible (raw_text, box, language, legibility,
  clipped_by_edge) plus editing-app watermarks;
* it never creates an issue and never corrects a spelling. Every issue is decided
  by plain code in ``preprocessor/qc_checks.py`` and goes through the single
  ``preprocessor/issue_gate`` boundary like every other QCIssue.

Pipeline (STEP 1):

1. ffmpeg stills at 2 per second, at most 1080 px wide;
2. a still is KEPT only when it differs from the last kept still (mean absolute
   gray difference on a 64 px thumbnail) or 2 s have passed; at most 40 kept;
3. each kept frame carries its SPAN (until the next kept frame, max 2 s), so a
   text that sits still for 3 s is still seen as 3 s of evidence;
4. one Gemini call per kept frame (pool of 5 workers), structured output;
5. a malformed answer fails CLOSED: ``ocr_invalid_shape`` / ``ocr_failure``, no
   facts, the OCR checks are skipped and the job continues.

The prompt is ``backend/prompts/ocr_prompt.txt`` and its hash is the
prompt_version recorded in the audit trail.
"""

from __future__ import annotations

import logging
import math
import os
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from agents.base import call_gemini, prompt_version, resolve_model
from preprocessor.qc_checks import FFMPEG_BIN, _run, probe_media

logger = logging.getLogger("preprocessor.ocr_facts")

BACKEND_ROOT = Path(__file__).resolve().parent.parent
PROMPT_PATH = BACKEND_ROOT / "prompts" / "ocr_prompt.txt"

STAGE = "ocr"
# P5 TEXT Part 2 diagnostic: an OPTIONAL thinking level for the OCR stage only.
# Unset means "do not send a thinking_config", so the behaviour is exactly what it
# was. MINIMAL is deliberately not accepted (this model errors on it).
OCR_THINKING_ENV = "GEMINI_OCR_THINKING_LEVEL"
# gemini-3.1-pro defaults to HIGH, so the level is always sent explicitly by the
# eval; only these two values are accepted and anything else is a clear error.
THINKING_LEVELS = ("MEDIUM", "HIGH")
STILLS_PER_SECOND = 2.0
MAX_KEPT_FRAMES = 40
# RUN 5b: OCR reads at most 24 kept frames. On-screen text in short-form video is
# front-loaded, so 24 covers the useful part while cutting the work (and the spend)
# by 40% against the 40-frame default. Env-overridable.
OCR_MAX_FRAMES = int(os.getenv("OCR_MAX_FRAMES", "24"))
MAX_WIDTH_PX = 1080
THUMB_PX = 64
# Mean absolute gray difference (0-255) above which a still is a new picture.
DEDUPE_THRESHOLD = 2.0
MAX_SPAN_SEC = 2.0
MAX_WORKERS = 5
# RUN 4 / Step 4: bounded OCR. The 600 s join budget let one stalled request eat
# the whole sensor (the incident ran the full 600 s with frames=0).
#
# Per request: 45 s. A 1080 px still normally takes ~4-15 s; 45 s is generous for
# the slow tail while keeping a single hung TLS read to under a minute.
# Overall: 240 s. At ~15 s/frame that still covers ~16 of the 40 kept frames (the
# useful on-screen text is front-loaded), and it leaves the rest of the job budget
# intact. Both are env-overridable.
OCR_REQUEST_TIMEOUT_MS = int(os.getenv("GEMINI_OCR_REQUEST_TIMEOUT_MS", "45000"))
OCR_TOTAL_BUDGET_SEC = float(os.getenv("OCR_TOTAL_BUDGET_SEC", "240"))
# Frame extraction is a separate, cheap 60 s operation; it must not borrow the
# whole analysis budget.
STILLS_TIMEOUT_SEC = float(os.getenv("OCR_STILLS_TIMEOUT_SEC", "60"))
# Backwards-compatible name used by the join() signature and the harness.
OCR_TIMEOUT_SEC = OCR_TOTAL_BUDGET_SEC

# The exact warning types the report and the harness look for.
INVALID_SHAPE_WARNING = "ocr_invalid_shape"
FAILURE_WARNING = "ocr_failure"

LANGUAGES = ("en", "si", "other")
LEGIBILITY = ("clear", "partial", "unreadable")
# P5 TEXT Part 2: overlay = added in editing, scene = physically in the footage.
TEXT_KINDS = ("overlay", "scene")

# Structured output schema. Boxes are [ymin, xmin, ymax, xmax]; the documented
# convention is a 0-1000 scale (the parser also accepts 0-1 fractions and pixels).
OCR_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "texts": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "raw_text": {"type": "string"},
                    "box_2d": {"type": "array", "items": {"type": "integer"}},
                    "language": {"type": "string", "enum": list(LANGUAGES)},
                    "legibility": {"type": "string", "enum": list(LEGIBILITY)},
                    "clipped_by_edge": {"type": "boolean"},
                    "text_kind": {"type": "string", "enum": list(TEXT_KINDS)},
                },
                "required": ["raw_text", "box_2d", "language", "legibility",
                             "clipped_by_edge", "text_kind"],
                "propertyOrdering": [
                    "raw_text", "box_2d", "language", "legibility", "clipped_by_edge",
                    "text_kind",
                ],
            },
        },
        "watermarks": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "box_2d": {"type": "array", "items": {"type": "integer"}},
                },
                "required": ["name", "box_2d"],
                "propertyOrdering": ["name", "box_2d"],
            },
        },
    },
    "required": ["texts", "watermarks"],
    "propertyOrdering": ["texts", "watermarks"],
}


class OcrInvalidShape(RuntimeError):
    """Gemini answered with something that is not the OCR schema; fail closed."""


class OcrUnavailable(RuntimeError):
    """The OCR sensor could not run at all (no video, no stills, no answer)."""


class OcrCallTimeout(OcrUnavailable):
    """One Gemini request for one frame exceeded its own timeout (Step 4)."""


class OcrBudgetExceeded(OcrUnavailable):
    """The OCR sensor's overall wall-clock budget ran out (Step 4)."""


def load_prompt() -> str:
    """The OCR prompt text (its sha256 prefix is the prompt_version)."""
    return PROMPT_PATH.read_text(encoding="utf-8")


def resolve_thinking_level(value: str | None = None) -> str | None:
    """``GEMINI_OCR_THINKING_LEVEL`` -> MEDIUM or HIGH, or None when unset.

    None means "send no thinking_config at all" (the pre-existing behaviour). Only
    MEDIUM and HIGH are accepted: gemini-3.1-pro defaults to HIGH, LOW is not
    supported by it and MINIMAL is rejected by the API, so any other value is a
    clear error rather than a silent fallback.
    """
    raw = value if value is not None else os.getenv(OCR_THINKING_ENV, "")
    text = str(raw or "").strip().upper()
    if not text:
        return None
    if text not in THINKING_LEVELS:
        raise ValueError(
            f"{OCR_THINKING_ENV} must be one of {', '.join(THINKING_LEVELS)} "
            f"(got {raw!r}); LOW and MINIMAL are not allowed for the OCR stage",
        )
    return text


def ocr_settings(max_frames: int = OCR_MAX_FRAMES) -> dict[str, Any]:
    """Everything that changes what the sensor reads (used by the eval fingerprint)."""
    return {
        "stills_per_second": STILLS_PER_SECOND,
        "max_width_px": MAX_WIDTH_PX,
        "thumb_px": THUMB_PX,
        "dedupe_threshold": DEDUPE_THRESHOLD,
        "max_span_sec": MAX_SPAN_SEC,
        "max_workers": MAX_WORKERS,
        "max_frames": max_frames,
        "thinking_level": resolve_thinking_level() or "unset",
    }


def _warning(warning_type: str, message: str) -> dict[str, Any]:
    return {
        "agent": "ocr",
        "stage": "qc_checks",
        "warning_type": warning_type,
        "message": message,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime()),
    }


def _empty_result(model: str, prompt_hash: str) -> dict[str, Any]:
    return {
        "status": "unavailable",
        "frames": [],
        "texts": [],
        "watermarks": [],
        "warnings": [],
        "seconds": 0.0,
        "model": model,
        "prompt_version": prompt_hash,
        "tokens_in": 0,
        "tokens_out": 0,
        "cost_usd": None,
    }


# --------------------------------------------------------------------------- #
# 1-3. stills, de-duplication and spans
# --------------------------------------------------------------------------- #
def extract_stills(video_path: str | Path, work_dir: Path) -> list[tuple[float, Path]]:
    """ffmpeg stills at 2 per second (max 1080 px wide) -> [(timestamp, path)]."""
    work_dir.mkdir(parents=True, exist_ok=True)
    pattern = str(work_dir / "still_%05d.jpg")
    command = [
        FFMPEG_BIN, "-hide_banner", "-nostats", "-v", "error", "-y",
        "-i", str(video_path),
        "-vf", f"fps={STILLS_PER_SECOND:g},scale='min({MAX_WIDTH_PX},iw)':-2",
        "-q:v", "3", pattern,
    ]
    completed = _run(command, timeout=STILLS_TIMEOUT_SEC)
    if completed.returncode != 0:
        raise OcrUnavailable("ffmpeg could not produce stills")
    stills = sorted(work_dir.glob("still_*.jpg"))
    if not stills:
        raise OcrUnavailable("ffmpeg produced no stills")
    return [
        (round(index / STILLS_PER_SECOND, 3), path)
        for index, path in enumerate(stills)
    ]


def _thumbnail(path: Path) -> np.ndarray:
    """64 px gray thumbnail as float32 (the only thing de-duplication looks at)."""
    with Image.open(path) as image:
        small = image.convert("L").resize((THUMB_PX, THUMB_PX), Image.BILINEAR)
        return np.asarray(small, dtype=np.float32)


def select_frames(
    stills: list[tuple[float, Path]],
    *,
    duration: float | None = None,
    max_frames: int = MAX_KEPT_FRAMES,
    threshold: float = DEDUPE_THRESHOLD,
) -> list[dict[str, Any]]:
    """Keep a still when the picture changed or 2 s passed; attach each SPAN."""
    kept: list[dict[str, Any]] = []
    last_thumb: np.ndarray | None = None
    for timestamp, path in stills:
        thumb = _thumbnail(path)
        changed = (
            last_thumb is None
            or float(np.mean(np.abs(thumb - last_thumb))) > threshold
        )
        waited = bool(kept) and timestamp - kept[-1]["timestamp_sec"] >= MAX_SPAN_SEC
        if kept and not changed and not waited:
            continue
        kept.append({"timestamp_sec": timestamp, "path": str(path)})
        last_thumb = thumb
        if len(kept) >= max_frames:
            break
    for index, frame in enumerate(kept):
        if index + 1 < len(kept):
            span = kept[index + 1]["timestamp_sec"] - frame["timestamp_sec"]
        elif duration:
            span = float(duration) - frame["timestamp_sec"]
        else:
            span = MAX_SPAN_SEC
        frame["span_sec"] = round(max(0.0, min(float(span), MAX_SPAN_SEC)), 3)
    return kept


# --------------------------------------------------------------------------- #
# box + payload validation (fail closed)
# --------------------------------------------------------------------------- #
def normalise_box(
    box: Any, width: int, height: int,
) -> tuple[float, float, float, float] | None:
    """[ymin, xmin, ymax, xmax] -> fractions of the frame, order kept.

    The documented convention is the 0-1000 scale; 0-1 fractions and absolute
    pixels are accepted too (the scale is read from the values, never guessed).
    """
    if not isinstance(box, (list, tuple)) or len(box) != 4:
        return None
    try:
        values = [float(value) for value in box]
    except (TypeError, ValueError):
        return None
    if any(not math.isfinite(value) for value in values):
        return None
    largest = max(abs(value) for value in values)
    if largest <= 1.0:
        scale_y = scale_x = 1.0
    elif largest <= 1000.0:
        scale_y = scale_x = 1000.0
    else:
        scale_y, scale_x = float(height or 1), float(width or 1)
    ymin, xmin, ymax, xmax = values
    top, bottom = sorted((ymin / scale_y, ymax / scale_y))
    left, right = sorted((xmin / scale_x, xmax / scale_x))

    def clamp(value: float) -> float:
        return round(min(1.0, max(0.0, value)), 4)

    return (clamp(top), clamp(left), clamp(bottom), clamp(right))


def validate_payload(
    payload: Any, *, width: int, height: int,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Strict validation of one frame's answer; raises OcrInvalidShape.

    Nothing is repaired: a missing key, a wrong type or an unusable box means the
    answer cannot be trusted, so the whole OCR run fails closed.
    """
    if not isinstance(payload, dict):
        raise OcrInvalidShape("the answer is not an object")
    texts_raw = payload.get("texts")
    marks_raw = payload.get("watermarks")
    if not isinstance(texts_raw, list) or not isinstance(marks_raw, list):
        raise OcrInvalidShape("texts/watermarks are not lists")

    texts: list[dict[str, Any]] = []
    for entry in texts_raw:
        if not isinstance(entry, dict):
            raise OcrInvalidShape("a text entry is not an object")
        raw_text = entry.get("raw_text")
        if not isinstance(raw_text, str) or not raw_text.strip():
            raise OcrInvalidShape("a text entry has no raw_text")
        box = normalise_box(entry.get("box_2d"), width, height)
        if box is None:
            raise OcrInvalidShape("a text entry has no usable box_2d")
        language = str(entry.get("language") or "").strip().lower()
        legibility = str(entry.get("legibility") or "").strip().lower()
        text_kind = str(entry.get("text_kind") or "").strip().lower()
        clipped = entry.get("clipped_by_edge")
        if not isinstance(clipped, bool):
            raise OcrInvalidShape("clipped_by_edge is not a boolean")
        texts.append({
            "raw_text": raw_text,  # EXACTLY as returned; never trimmed or fixed
            "box_2d": box,
            "language": language if language in LANGUAGES else "other",
            "legibility": legibility if legibility in LEGIBILITY else "partial",
            "clipped_by_edge": clipped,
            # Unknown or missing kind is treated as scene, so it can never fire.
            "text_kind": text_kind if text_kind in TEXT_KINDS else "scene",
        })

    watermarks: list[dict[str, Any]] = []
    for entry in marks_raw:
        if not isinstance(entry, dict):
            raise OcrInvalidShape("a watermark entry is not an object")
        name = entry.get("name")
        if not isinstance(name, str) or not name.strip():
            raise OcrInvalidShape("a watermark entry has no name")
        box = normalise_box(entry.get("box_2d"), width, height)
        if box is None:
            raise OcrInvalidShape("a watermark entry has no usable box_2d")
        watermarks.append({"name": name, "box_2d": box})
    return texts, watermarks


def _read_frame(
    frame: dict[str, Any],
    index: int,
    prompt: str,
    model: str,
    width: int,
    height: int,
    usage: dict[str, int],
    thinking_level: str | None = None,
    timing_out: dict | None = None,
    on_call: Any = None,
) -> dict[str, Any]:
    """One Gemini call for one kept frame -> that frame's validated facts.

    RUN 4 / Step 4: every request carries an explicit timeout, and ``on_call``
    reports which frame is in flight so a stall names the call that hung.
    """
    if on_call is not None:
        on_call(index, frame.get("timestamp_sec"))
    with Image.open(frame["path"]) as image:
        try:
            payload = call_gemini(
                prompt,
                images=[image.copy()],
                model_name=model,
                stage=STAGE,
                response_schema=OCR_SCHEMA,
                usage_out=usage,
                thinking_level=thinking_level,
                timing_out=timing_out,
                timeout_ms=OCR_REQUEST_TIMEOUT_MS,
            )
        except Exception as exc:
            if type(exc).__name__ == "GeminiStallError":
                raise OcrCallTimeout(
                    f"frame {index} at {frame.get('timestamp_sec')} s did not answer "
                    f"within {OCR_REQUEST_TIMEOUT_MS / 1000:.0f} s"
                ) from exc
            raise
    texts, watermarks = validate_payload(payload, width=width, height=height)
    for entry in texts + watermarks:
        entry["frame_index"] = index
        entry["timestamp_sec"] = frame["timestamp_sec"]
        entry["span_sec"] = frame["span_sec"]
    return {"texts": texts, "watermarks": watermarks}


# --------------------------------------------------------------------------- #
# the entry point and the background task
# --------------------------------------------------------------------------- #
def estimate_cost(
    model: str, input_tokens: int, output_tokens: int, at: Any = None,
) -> float | None:
    """Cost from the project's own rate table; None means the price is unknown.

    Delegates to ``worker.cost_router`` (the single pricing source, RUN 5c 1a), and
    passes the usage timestamp so a promo cliff is applied to the OCR spend too.
    """
    from worker.cost_router import CostRouter, has_price

    if not has_price(model):
        return None
    return CostRouter(persist=False).calculate_cost(
        "gemini", model, input_tokens=input_tokens, output_tokens=output_tokens, at=at,
    )


def extract_ocr_facts(
    video_path: str | Path,
    *,
    model: str | None = None,
    prompt: str | None = None,
    max_frames: int = OCR_MAX_FRAMES,
    work_dir: Path | None = None,
    thinking_level: str | None = None,
) -> dict[str, Any]:
    """Read the on-screen text of one video. Never raises; fails closed.

    Returns the facts the text checks read (``texts``/``watermarks``), the kept
    frames with their spans, the warnings, seconds, model, prompt_version and the
    tokens/cost. ``status`` is ``measured`` only when every kept frame answered in
    the expected shape.
    """
    started = time.perf_counter()
    model_name = model or resolve_model(STAGE)
    level = resolve_thinking_level(thinking_level)
    prompt_text = prompt if prompt is not None else load_prompt()
    result = _empty_result(model_name, prompt_version(prompt_text))
    result["thinking_level"] = level or "unset"
    result["ocr_settings"] = ocr_settings(max_frames)
    path = Path(video_path)
    if not path.exists():
        result["warnings"].append(_warning(
            FAILURE_WARNING,
            "The video file was not found; the on-screen text checks were skipped.",
        ))
        result["seconds"] = round(time.perf_counter() - started, 2)
        return result

    usage: dict[str, int] = {"input_tokens": 0, "output_tokens": 0,
                             "thinking_tokens": 0, "total_tokens": 0}
    timing: dict[str, float] = {"lock_wait_sec": 0.0, "api_sec": 0.0,
                                "retry_sec": 0.0, "attempts": 0}
    tmp_dir: tempfile.TemporaryDirectory | None = None
    try:
        media = probe_media(path)
        width = int(media.get("width") or 0)
        height = int(media.get("height") or 0)
        duration = media.get("duration") or None
        if work_dir is None:
            tmp_dir = tempfile.TemporaryDirectory(prefix="ocr_stills_")
            work = Path(tmp_dir.name)
        else:
            work = Path(work_dir)
        frames = select_frames(extract_stills(path, work), duration=duration,
                               max_frames=max_frames)
        texts: list[dict[str, Any]] = []
        watermarks: list[dict[str, Any]] = []
        # RUN 5b: partial results are KEPT. The old loop let one OcrBudgetExceeded
        # from a later frame discard every frame already parsed (job 61f3372a paid
        # for 24 successful reads and reported frames=0). Now a finished frame is
        # merged immediately, and exhausting the budget ends the loop as `degraded`
        # with the count actually read.
        budget_started = time.perf_counter()
        frames_read: list[int] = []
        budget_hit = False
        last_error: Exception | None = None

        # Bounded pool: 5 requests in flight, but call_gemini serialises the SDK call
        # itself (spec 02), so this bounds submitted work, not the network.
        with ThreadPoolExecutor(max_workers=MAX_WORKERS) as pool:
            futures = [
                pool.submit(_read_frame, frame, index, prompt_text, model_name,
                            width, height, usage, level, timing)
                for index, frame in enumerate(frames)
            ]
            for index, future in enumerate(futures):
                if time.perf_counter() - budget_started >= OCR_TOTAL_BUDGET_SEC:
                    budget_hit = True
                    last_error = OcrBudgetExceeded(
                        f"the {OCR_TOTAL_BUDGET_SEC:.0f} s budget ran out after "
                        f"{len(frames_read)} of {len(frames)} frames"
                    )
                    break
                try:
                    facts = future.result()
                except OcrUnavailable as exc:
                    # A timeout or a spent budget stops the run but keeps what is done.
                    budget_hit = True
                    last_error = exc
                    break
                except OcrInvalidShape:
                    # A malformed answer is a hard failure for the sensor, as before.
                    raise
                texts.extend(facts["texts"])
                watermarks.extend(facts["watermarks"])
                frames_read.append(index)

        read_count = len(frames_read)
        total_count = len(frames)
        if read_count == 0:
            # Nothing usable: stay unavailable, but name the reason precisely.
            if last_error is not None:
                raise last_error
            raise OcrUnavailable("no frame could be read")
        result.update({
            # Partial coverage is `degraded`, never a silent `measured`.
            "status": "measured" if not budget_hit and read_count == total_count else "degraded",
            "frames_read": read_count,
            "frames_planned": total_count,
            "partial": budget_hit or read_count < total_count,
            "frames": [
                {"index": index, "timestamp_sec": frames[index]["timestamp_sec"],
                 "span_sec": frames[index]["span_sec"]}
                for index in frames_read
            ],
            "texts": texts,
            "watermarks": watermarks,
        })
        if result["partial"]:
            result["warnings"].append(_warning(
                FAILURE_WARNING,
                f"The on-screen text sensor read {read_count} of {total_count} frames "
                f"before it stopped ({type(last_error).__name__ if last_error else 'budget'}); "
                "the text checks use only the frames that were read.",
            ))
        logger.info(
            "On-screen text: model=%s frames=%d texts=%d watermarks=%d tokens=%d/%d",
            model_name, len(frames), len(texts), len(watermarks),
            usage["input_tokens"], usage["output_tokens"],
        )
    except OcrInvalidShape as exc:
        result["warnings"].append(_warning(
            INVALID_SHAPE_WARNING,
            f"The on-screen text answer was not the expected shape ({exc}); "
            "no text facts were used and the text checks were skipped.",
        ))
    except OcrUnavailable as exc:
        result["warnings"].append(_warning(
            FAILURE_WARNING,
            f"The on-screen text sensor could not run ({exc}); "
            "the text checks were skipped.",
        ))
    except Exception as exc:  # noqa: BLE001 - the job must continue
        result["warnings"].append(_warning(
            FAILURE_WARNING,
            f"The on-screen text sensor failed ({type(exc).__name__}); "
            "the text checks were skipped.",
        ))
    finally:
        if tmp_dir is not None:
            tmp_dir.cleanup()
    result["seconds"] = round(time.perf_counter() - started, 2)
    result["tokens_in"] = usage["input_tokens"]
    result["tokens_out"] = usage["output_tokens"]
    result["tokens_thinking"] = usage["thinking_tokens"]
    result["tokens_total"] = usage["total_tokens"]
    # P5 TEXT Part 2 STEP 5: 429/retry/backoff time is recorded separately.
    result["retry_sec"] = round(timing.get("retry_sec", 0.0), 3)
    result["api_sec"] = round(timing.get("api_sec", 0.0), 3)
    result["lock_wait_sec"] = round(timing.get("lock_wait_sec", 0.0), 3)
    result["cost_usd"] = estimate_cost(
        model_name, usage["input_tokens"], usage["output_tokens"] + usage["thinking_tokens"],
    )
    return result


class OcrFactsTask:
    """The OCR sensor as a background task (joined before run_qc_checks)."""

    def __init__(self, video_path: str, model: str | None = None,
                 thinking_level: str | None = None):
        self.video_path = str(video_path)
        self.model = model
        self.thinking_level = thinking_level
        self.result: dict[str, Any] | None = None
        self.error: str | None = None
        self.seconds = 0.0
        self.timed_out = False
        self._thread = threading.Thread(target=self._run, name="ocr-facts", daemon=True)

    def start(self) -> "OcrFactsTask":
        self._thread.start()
        return self

    def _run(self) -> None:
        started = time.perf_counter()
        try:
            self.result = extract_ocr_facts(
                self.video_path, model=self.model, thinking_level=self.thinking_level,
            )
        except Exception as exc:  # noqa: BLE001 - the task never kills the job
            self.error = f"{type(exc).__name__}: {exc}"
            logger.warning("On-screen text (OCR) sensor failed: %s", self.error)
        finally:
            self.seconds = time.perf_counter() - started

    def join(self, timeout: float | None = OCR_TIMEOUT_SEC) -> "OcrFactsTask":
        self._thread.join(timeout)
        if self._thread.is_alive():
            self.timed_out = True
            self.error = f"did not finish within {timeout:.0f} s"
            logger.warning("On-screen text (OCR) sensor %s", self.error)
        return self

