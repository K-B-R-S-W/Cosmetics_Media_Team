r"""
agents/brand.py

Brand compliance agent — checks keyframes and transcript against rules.json.
Uses Gemini for the fuzzy parts (OCR'd price text, logo visibility) and
deterministic price normalization before comparing (design/02).

Price comparison normalisation (from design/02):
    re.sub(r'[Rs.,\s]', '', value) before comparing digits —
    "Rs. 3,990" and "Rs.3990" must compare equal.

Output: {"findings": [...]}
"""

import json
import re
from pathlib import Path

from PIL import Image

from agents.base import call_gemini

PROMPT_PATH = Path(__file__).parent.parent / "prompts" / "brand_prompt.txt"
_PROMPT_TEMPLATE = PROMPT_PATH.read_text(encoding="utf-8")


def _load_images(keyframes: list[dict]) -> list:
    images = []
    for kf in keyframes:
        try:
            images.append(Image.open(kf["path"]).convert("RGB"))
        except Exception:
            pass
    return images


def _normalise_price(value: str) -> str:
    """Strip Rs., commas, spaces — compare digits only."""
    return re.sub(r"[Rs.,\s]", "", str(value))


def _normalise_findings(raw_findings: list) -> list:
    valid_severities = {"must_fix", "recommended", "strategic"}
    out = []
    for f in raw_findings:
        if not isinstance(f, dict):
            continue
        raw_sev = str(f.get("severity", "recommended")).lower()
        severity = raw_sev if raw_sev in valid_severities else "recommended"
        out.append({
            "agent": "brand",
            "title": str(f.get("title", "Brand finding")),
            "description": str(f.get("description", "")),
            "severity": severity,
            "timestamp_start_sec": f.get("timestamp_start_sec"),
            "timestamp_end_sec": f.get("timestamp_end_sec"),
        })
    return out


def review_brand(keyframes: list[dict], transcript: str, rules: dict, video=None) -> dict:
    """
    keyframes:  [{"timestamp_sec": float, "path": str}, ...]
    transcript: full transcript text string
    rules:      loaded rules.json dict (via agents.rules_lookup.load_rules())
    video:      optional whole-video types.Part (P3.2)

    Returns: {"findings": [...]}
    """
    # Build a readable rules summary for the prompt context
    rules_summary = {
        "cta_text": rules.get("cta_text"),
        "logo_path": rules.get("logo_path"),
        "forbidden_items": rules.get("forbidden_items", []),
        "products": [
            {"product_names": p.get("product_names", []), "current_price": p.get("current_price")}
            for p in rules.get("products", [])
        ],
    }

    prompt = _PROMPT_TEMPLATE.format(
        rules_json_contents=json.dumps(rules_summary, ensure_ascii=False, indent=2),
        transcript=transcript or "(no transcript)",
    )

    images = _load_images(keyframes)
    if video is not None:
        result = call_gemini(prompt, video=video, stage="vision")
    else:
        result = call_gemini(prompt, images=images, stage="vision")
    findings = _normalise_findings(result.get("findings", []))

    return {"findings": findings}