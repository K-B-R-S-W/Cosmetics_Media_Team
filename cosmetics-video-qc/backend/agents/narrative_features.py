"""
agents/narrative_features.py

Extracts structural narrative conversion features:
- hook_pattern (first 3-5 seconds)
- cta_type (ending 3-5 seconds)

P3.3 B1: an unusable response is a warning (``narrative_response_invalid_shape``)
and the confidence is null when the model gave none — never an invented 0.8.
"""

import logging
from pathlib import Path
from PIL import Image

from agents.base import call_gemini

logger = logging.getLogger("agents.narrative_features")

PROMPT_PATH = Path(__file__).parent.parent / "prompts" / "narrative_features_prompt.txt"
_PROMPT_TEMPLATE = PROMPT_PATH.read_text(encoding="utf-8")

INVALID_SHAPE_WARNING = "narrative_response_invalid_shape"
# Keys the prompt asks for; a dict with none of them is a wrong shape.
EXPECTED_KEYS = ("hook_pattern", "hook_summary", "cta_type", "cta_text", "confidence")

VALID_HOOK_PATTERNS = {
    "problem_agitate_solution",
    "curiosity_gap",
    "bold_claim",
    "before_after_visual",
    "direct_offer",
    "storytelling",
    "other",
}

VALID_CTA_TYPES = {
    "link_in_bio",
    "promo_code",
    "comment_keyword",
    "save_share",
    "visit_store",
    "none",
}


def _load_images(keyframes: list[dict]) -> list:
    images = []
    for kf in keyframes:
        try:
            img = Image.open(kf["path"]).convert("RGB")
            images.append(img)
        except Exception:
            pass
    return images


def _confidence(value) -> float | None:
    """Clamp the model's confidence to [0, 1]; None when the model gave none."""
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return max(0.0, min(1.0, number))


def extract_narrative_features(keyframes: list[dict], transcript: str, video=None) -> dict:
    """
    keyframes: [{"timestamp_sec": float, "path": str}, ...]
    transcript: full transcript text string
    video: optional whole-video types.Part (P3.2)

    Returns:
    {
        "hook_pattern": str,
        "hook_summary": str,
        "cta_type": str,
        "cta_text": str,
        "confidence": float
    }
    """
    prompt = _PROMPT_TEMPLATE.format(transcript=transcript or "(no transcript)")

    try:
        if video is not None:
            result = call_gemini(prompt, video=video, stage="narrative")
        else:
            result = call_gemini(prompt, images=_load_images(keyframes), stage="narrative")
    except Exception:
        return {
            "hook_pattern": "other",
            "hook_summary": "Intro hook",
            "cta_type": "none",
            "cta_text": "",
            "confidence": 0.0,
            "warnings": [],
        }

    if not isinstance(result, dict) or not any(key in result for key in EXPECTED_KEYS):
        # Fail closed: warn and return empty features, never a made-up confidence.
        logger.warning(
            "Narrative extraction returned an unusable response shape (%s)", type(result).__name__
        )
        return {
            "hook_pattern": "other",
            "hook_summary": "",
            "cta_type": "none",
            "cta_text": "",
            "confidence": None,
            "warnings": [INVALID_SHAPE_WARNING],
        }

    hook_pattern = str(result.get("hook_pattern") or "other").lower().strip()
    if hook_pattern not in VALID_HOOK_PATTERNS:
        hook_pattern = "other"

    cta_type = str(result.get("cta_type") or "none").lower().strip()
    if cta_type not in VALID_CTA_TYPES:
        cta_type = "none"

    confidence = _confidence(result.get("confidence"))

    return {
        "hook_pattern": hook_pattern,
        "hook_summary": str(result.get("hook_summary") or ""),
        "cta_type": cta_type,
        "cta_text": str(result.get("cta_text") or ""),
        "confidence": confidence,
        "warnings": [],
    }
