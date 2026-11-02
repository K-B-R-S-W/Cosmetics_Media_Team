"""
agents/narrative_features.py

Extracts structural narrative conversion features:
- hook_pattern (first 3-5 seconds)
- cta_type (ending 3-5 seconds)
"""

from pathlib import Path
from PIL import Image

from agents.base import call_gemini

PROMPT_PATH = Path(__file__).parent.parent / "prompts" / "narrative_features_prompt.txt"
_PROMPT_TEMPLATE = PROMPT_PATH.read_text(encoding="utf-8")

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
        }

    hook_pattern = result.get("hook_pattern", "other").lower().strip()
    if hook_pattern not in VALID_HOOK_PATTERNS:
        hook_pattern = "other"

    cta_type = result.get("cta_type", "none").lower().strip()
    if cta_type not in VALID_CTA_TYPES:
        cta_type = "none"

    confidence = float(result.get("confidence", 0.8))
    confidence = max(0.0, min(1.0, confidence))

    return {
        "hook_pattern": hook_pattern,
        "hook_summary": str(result.get("hook_summary", "")),
        "cta_type": cta_type,
        "cta_text": str(result.get("cta_text", "")),
        "confidence": confidence,
    }
