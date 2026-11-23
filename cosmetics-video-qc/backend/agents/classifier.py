"""
agents/classifier.py

Content-type classifier — Gemini call using keyframes + transcript.
Output: {"content_type", "confidence", "reasoning", "needs_manual_review"}
per design/02_agent_io_contracts.md.

Low-confidence results (< CLASSIFIER_CONFIDENCE_THRESHOLD) set
needs_manual_review = True so the UI shows the override radio buttons
instead of proceeding silently with a shaky classification.

P3.3 B1: a response we cannot read keeps the "product" default only when it is
flagged — confidence is None (never 0.0 invented), a warning is returned and the
orchestrator marks the job "degraded".
"""

import logging
import os
from pathlib import Path

from PIL import Image

from agents.base import call_gemini

logger = logging.getLogger("agents.classifier")

PROMPT_PATH = Path(__file__).parent.parent / "prompts" / "classifier_prompt.txt"
CLASSIFIER_THRESHOLD = float(os.getenv("CLASSIFIER_CONFIDENCE_THRESHOLD", "0.70"))

# RUN 11 / F-16: this was documented in .env.example but nothing read it (the file the
# audit brief named, agents/competitor_classifier.py, does not exist). call_gemini()
# has always accepted timeout_ms, so a long classification can be bounded without
# changing any other stage's behaviour.
CLASSIFIER_TIMEOUT_ENV = "GEMINI_CLASSIFIER_TIMEOUT_MS"
CLASSIFIER_TIMEOUT_DEFAULT_MS = 20000


def classifier_timeout_ms() -> int:
    """The classifier's HTTP timeout. A blank or invalid value means the default."""
    raw = (os.getenv(CLASSIFIER_TIMEOUT_ENV) or "").strip()
    if not raw:
        return CLASSIFIER_TIMEOUT_DEFAULT_MS
    try:
        value = int(raw)
    except ValueError:
        return CLASSIFIER_TIMEOUT_DEFAULT_MS
    return value if value > 0 else CLASSIFIER_TIMEOUT_DEFAULT_MS

INVALID_SHAPE_WARNING = "classifier_response_invalid_shape"
# Keys the prompt asks for; a dict with none of them is a wrong shape.
EXPECTED_KEYS = ("content_type", "product_category", "creative_format", "confidence")
# P3.3 B2: the raw response is logged (first 200 chars + its JSON type) so a bad
# shape can be diagnosed later. Keys and request bodies are never logged.
RAW_RESPONSE_LOG_CHARS = 200

# Load prompt once at import time — prompt is a content edit, not a code change
_PROMPT_TEMPLATE = PROMPT_PATH.read_text(encoding="utf-8")

VALID_TYPES = {"product", "trend", "educational", "testimonial", "other"}
VALID_PRODUCT_CATEGORIES = {"skincare", "haircare", "makeup", "fragrance", "bodycare", "tools", "general"}
VALID_FORMATS = {"ugc_review", "tutorial", "transformation", "product_showcase", "behind_the_scenes", "entertainment"}


def _load_images(keyframes: list[dict]) -> list:
    """Load keyframe files as PIL Images for the Gemini multimodal API."""
    images = []
    for kf in keyframes:
        try:
            img = Image.open(kf["path"]).convert("RGB")
            images.append(img)
        except Exception:
            pass  # skip unreadable frames rather than crashing
    return images


def _confidence(value) -> float | None:
    """Clamp the model's confidence to [0, 1]; None when the model gave none."""
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return max(0.0, min(1.0, number))


def _json_type(value) -> str:
    """The JSON type name of a parsed response (object/array/string/...)."""
    if isinstance(value, dict):
        return "object"
    if isinstance(value, list):
        return "array"
    if isinstance(value, str):
        return "string"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, (int, float)):
        return "number"
    return "null" if value is None else type(value).__name__


def _unwrap_single_object(result):
    """A one-element list holding an object -> that object (RUN 5l).

    The model occasionally wraps the answer in an array of one, e.g.
    ``[{"content_type": ...}]``. That carries every key the prompt asked for, so
    rejecting it forced a needless retry. A LONGER list stays rejected: it means the
    model returned several classifications and there is no safe way to pick one.
    """
    if isinstance(result, list) and len(result) == 1 and isinstance(result[0], dict):
        return result[0]
    return result


def _has_usable_shape(result) -> bool:
    """A dict with at least one of the keys the prompt asks for (P3.3 B1)."""
    candidate = _unwrap_single_object(result)
    return isinstance(candidate, dict) and any(key in candidate for key in EXPECTED_KEYS)


def _log_invalid_shape(result, attempt: int) -> None:
    """Log only the first 200 characters and the JSON type - never keys or bodies."""
    logger.warning(
        "Classification returned an unusable response (json_type=%s, attempt=%d, "
        "first %d chars=%r)",
        _json_type(result),
        attempt,
        RAW_RESPONSE_LOG_CHARS,
        str(result)[:RAW_RESPONSE_LOG_CHARS],
    )


def _call_classifier(prompt: str, keyframes: list[dict], video):
    # RUN 11 / F-16: the documented GEMINI_CLASSIFIER_TIMEOUT_MS is now applied here.
    timeout_ms = classifier_timeout_ms()
    if video is not None:
        return call_gemini(prompt, video=video, stage="vision", timeout_ms=timeout_ms)
    return call_gemini(
        prompt, images=_load_images(keyframes), stage="vision", timeout_ms=timeout_ms,
    )


def classify(keyframes: list[dict], transcript: str, video=None) -> dict:
    """
    keyframes: [{"timestamp_sec": float, "path": str}, ...]
    transcript: full transcript text string
    video: optional whole-video types.Part (P3.2); when given, Gemini watches
           the video instead of the keyframes.

    Returns:
    {
        "content_type": str,
        "product_category": str,
        "creative_format": str,
        "confidence": float,
        "reasoning": str,
        "needs_manual_review": bool
    }
    """
    prompt = _PROMPT_TEMPLATE.format(transcript=transcript or "(no transcript)")

    result = _unwrap_single_object(_call_classifier(prompt, keyframes, video))
    if not _has_usable_shape(result):
        # P3.3 B2: one retry, and only for a wrong shape (never for an error).
        _log_invalid_shape(result, attempt=1)
        result = _unwrap_single_object(_call_classifier(prompt, keyframes, video))
        if not _has_usable_shape(result):
            _log_invalid_shape(result, attempt=2)
            # Fail closed (P3.3 B1): the default is kept but it is flagged — no
            # confidence is invented and the warning degrades the report.
            return {
                "content_type": "product",
                "product_category": "general",
                "creative_format": "ugc_review",
                "confidence": None,
                "reasoning": "Classification unavailable — the response shape was unusable; defaulted to product",
                "needs_manual_review": True,
                "warnings": [INVALID_SHAPE_WARNING],
                "degraded": True,
            }

    content_type = str(result.get("content_type") or "other").lower().strip()
    if content_type not in VALID_TYPES:
        content_type = "other"

    product_cat = str(result.get("product_category") or "general").lower().strip()
    if product_cat not in VALID_PRODUCT_CATEGORIES:
        product_cat = "general"

    creative_fmt = str(result.get("creative_format") or "ugc_review").lower().strip()
    if creative_fmt not in VALID_FORMATS:
        creative_fmt = "ugc_review"

    confidence = _confidence(result.get("confidence"))

    return {
        "content_type": content_type,
        "product_category": product_cat,
        "creative_format": creative_fmt,
        "confidence": confidence,
        "reasoning": str(result.get("reasoning", "")),
        "needs_manual_review": confidence is None or confidence < CLASSIFIER_THRESHOLD,
        "warnings": [],
        "degraded": False,
    }

