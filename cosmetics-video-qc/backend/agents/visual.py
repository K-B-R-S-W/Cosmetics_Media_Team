"""
agents/visual.py

Visual QC agent — sends the whole video (P3.2) or keyframes to Gemini and
returns a list of findings. Content type is passed in because what counts as
"correct" depends on it (e.g. product visibility is not required for
trend/educational content).

Output: {"findings": [...], "warnings": [...], "degraded": bool}.
A response that is neither a wrapper with "findings" nor a bare list is a
degraded result with a warning — never a silent empty list (P3.2 addition).
"""

import logging
from pathlib import Path

from PIL import Image

from config.company_profile import localise
from agents.base import call_gemini

logger = logging.getLogger("agents.visual")

PROMPT_PATH = Path(__file__).parent.parent / "prompts" / "visual_prompt.txt"
_PROMPT_TEMPLATE = PROMPT_PATH.read_text(encoding="utf-8")


def _load_images(keyframes: list[dict]) -> list:
    images = []
    for kf in keyframes:
        try:
            images.append(Image.open(kf["path"]).convert("RGB"))
        except Exception:
            pass
    return images


def _format_known_events(known_events: list | None) -> str:
    if not known_events:
        return "(none detected)"
    lines = []
    for event in known_events:
        start = float(getattr(event, "start_sec", 0.0))
        end = float(getattr(event, "end_sec", 0.0))
        label = getattr(event, "event_type", "") or str(getattr(event, "category", "")).lower()
        description = getattr(event, "description", "") or ""
        lines.append(f"- {start:.1f}-{end:.1f}s {label}: {description}")
    return "\n".join(lines)


def _extract_findings(result) -> tuple[list | None, str | None]:
    """Return (raw_findings, warning). A warning means the shape was unusable."""
    if isinstance(result, list):
        return result, None
    if isinstance(result, dict):
        findings = result.get("findings")
        if isinstance(findings, list):
            return findings, None
    return None, "visual_response_invalid_shape"


def _normalise_findings(raw_findings: list) -> list:
    """Ensure each finding has the correct shape, filling missing fields with safe defaults."""
    out = []
    valid_severities = {"must_fix", "recommended", "strategic"}
    for f in raw_findings:
        if not isinstance(f, dict):
            continue
        severity = f.get("severity", "recommended")
        if severity not in valid_severities:
            severity = "recommended"
        out.append({
            "agent": "visual",
            "title": str(f.get("title", "Visual finding")),
            "description": str(f.get("description", "")),
            "evidence": str(f.get("evidence") or f.get("description", "")),
            "severity": severity,
            "timestamp_start_sec": f.get("timestamp_start_sec"),
            "timestamp_end_sec": f.get("timestamp_end_sec"),
        })
    return out


def review_visual(keyframes: list[dict], content_type: str, video=None, known_events: list | None = None,
                  measured_facts: str = "") -> dict:
    """
    keyframes:    [{"timestamp_sec": float, "path": str}, ...] (evidence/thumbnails)
    content_type: from the classifier
    video:        optional whole-video types.Part (P3.2); used instead of keyframes
    known_events: camera/transition events already measured, so editorial
                  transitions are not reported as camera problems

    Returns: {"findings": [...], "warnings": [...], "degraded": bool}
    """
    prompt = localise(_PROMPT_TEMPLATE, for_format=True).format(
        content_type=content_type,
        known_events=_format_known_events(known_events),
        measured_facts=measured_facts or "(none measured)",
    )

    if video is not None:
        result = call_gemini(prompt, video=video, stage="vision", usage_stage="visual_review")
    else:
        result = call_gemini(
            prompt, images=_load_images(keyframes), stage="vision", usage_stage="visual_review",
        )

    raw_findings, warning = _extract_findings(result)
    if warning is not None:
        logger.warning("Visual review returned an unusable response shape (%s)", type(result).__name__)
        return {"findings": [], "warnings": [warning], "degraded": True}
    return {"findings": _normalise_findings(raw_findings), "warnings": [], "degraded": False}
