r"""
agents/brand.py

Brand compliance agent — checks keyframes and transcript against rules.json.
Uses Gemini for the fuzzy parts (OCR'd price text, logo visibility) and
deterministic price normalization before comparing (design/02).

Price comparison normalisation (from design/02):
    re.sub(r'[Rs.,\s]', '', value) before comparing digits —
    "Rs. 3,990" and "Rs.3990" must compare equal.

Output: {"findings": [...], "warnings": [...]}. A response whose shape we cannot use is
a warning (``brand_response_invalid_shape``), never a silent empty list (P3.3 B1).
"""

import json
import logging
import re
from pathlib import Path

from PIL import Image

from agents.base import call_gemini
from agents.rules_lookup import find_product_rules

logger = logging.getLogger("agents.brand")

PROMPT_PATH = Path(__file__).parent.parent / "prompts" / "brand_prompt.txt"
_PROMPT_TEMPLATE = PROMPT_PATH.read_text(encoding="utf-8")

INVALID_SHAPE_WARNING = "brand_response_invalid_shape"
# A finding that calls a rules.json product "wrong" is a spelling false positive
# (P3.3 B2, A6): normalisation decides, not the model's wording.
WRONG_PRODUCT_PATTERN = re.compile(r"wrong product|incorrect product|product mismatch", re.IGNORECASE)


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


def _extract_findings(result) -> tuple[list | None, str | None]:
    """Return (raw_findings, warning). A warning means the shape was unusable."""
    if isinstance(result, list):
        return result, None
    if isinstance(result, dict) and isinstance(result.get("findings"), list):
        return result["findings"], None
    return None, INVALID_SHAPE_WARNING


def _normalise_findings(raw_findings: list, rules: dict | None = None) -> list:
    valid_severities = {"must_fix", "recommended", "strategic"}
    out = []
    for f in raw_findings:
        if not isinstance(f, dict):
            continue
        raw_sev = str(f.get("severity", "recommended")).lower()
        severity = raw_sev if raw_sev in valid_severities else "recommended"
        title = str(f.get("title", "Brand finding"))
        description = str(f.get("description", ""))
        if _is_spelling_false_positive(rules, f"{title} {description}"):
            # P3.3 B2 (A6): a rules.json product in any spelling is not a wrong product.
            logger.info("Brand finding %r dropped: it names a rules.json product", title)
            continue
        out.append({
            "agent": "brand",
            "title": title,
            "description": description,
            "evidence": str(f.get("evidence") or description),
            "severity": severity,
            "timestamp_start_sec": f.get("timestamp_start_sec"),
            "timestamp_end_sec": f.get("timestamp_end_sec"),
        })
    return out


def _is_spelling_false_positive(rules: dict | None, text: str) -> bool:
    """True when a "wrong product" finding actually names a rules.json product."""
    if not rules or not text or not WRONG_PRODUCT_PATTERN.search(text):
        return False
    return find_product_rules(rules, text) is not None


def review_brand(keyframes: list[dict], transcript: str, rules: dict, video=None,
                 measured_facts: str = "") -> dict:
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
        measured_facts=measured_facts or "(none measured)",
    )

    images = _load_images(keyframes)
    if video is not None:
        result = call_gemini(prompt, video=video, stage="vision", usage_stage="brand_review")
    else:
        result = call_gemini(
            prompt, images=images, stage="vision", usage_stage="brand_review",
        )

    raw_findings, warning = _extract_findings(result)
    if warning is not None:
        # Fail closed: warn instead of returning an empty list silently (P3.3 B1).
        logger.warning(
            "Brand review returned an unusable response shape (%s)", type(result).__name__
        )
        return {"findings": [], "warnings": [warning]}

    return {"findings": _normalise_findings(raw_findings, rules), "warnings": []}