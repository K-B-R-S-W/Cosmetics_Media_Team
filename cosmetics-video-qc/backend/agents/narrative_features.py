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

from config.company_profile import localise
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


def _unwrap_narrative_result(result):
    if isinstance(result, list):
        first_dict = next((item for item in result if isinstance(item, dict)), None)
        if first_dict is not None:
            logger.info("Narrative extraction returned a list; unwrapped first dict element")
            return first_dict
    return result


def _is_usable_narrative_result(result) -> bool:
    return isinstance(result, dict) and any(key in result for key in EXPECTED_KEYS)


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
    prompt = localise(_PROMPT_TEMPLATE, for_format=True).format(
        transcript=transcript or "(no transcript)"
    )
    images = None if video is not None else _load_images(keyframes)

    def _invoke():
        if video is not None:
            return call_gemini(prompt, video=video, stage="narrative")
        return call_gemini(prompt, images=images, stage="narrative")

    try:
        result = _invoke()
    except Exception:
        return {
            "hook_pattern": "other",
            "hook_summary": "Intro hook",
            "cta_type": "none",
            "cta_text": "",
            "confidence": 0.0,
            "warnings": [],
        }

    result = _unwrap_narrative_result(result)
    if not _is_usable_narrative_result(result):
        logger.info(
            "Narrative extraction returned an unusable shape (%s); retrying once",
            type(result).__name__,
        )
        try:
            result = _unwrap_narrative_result(_invoke())
        except Exception:
            result = None

    if not _is_usable_narrative_result(result):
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
