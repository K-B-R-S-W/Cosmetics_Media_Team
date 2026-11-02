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

INVALID_SHAPE_WARNING = "classifier_response_invalid_shape"
# Keys the prompt asks for; a dict with none of them is a wrong shape.
EXPECTED_KEYS = ("content_type", "product_category", "creative_format", "confidence")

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

    if video is not None:
        result = call_gemini(prompt, video=video, stage="vision")
    else:
        result = call_gemini(prompt, images=_load_images(keyframes), stage="vision")

    if not isinstance(result, dict) or not any(key in result for key in EXPECTED_KEYS):
        # Fail closed (P3.3 B1): the default is kept but it is flagged — no
        # confidence is invented and the warning degrades the report.
        logger.warning(
            "Classification returned an unusable response shape (%s)", type(result).__name__
        )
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

