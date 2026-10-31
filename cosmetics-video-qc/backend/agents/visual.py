"""
agents/visual.py

Visual QC agent — sends keyframes to Gemini and returns a list of findings.
Content type is passed in because what counts as "correct" depends on it
(e.g. product visibility is not required for trend/educational content).

Output: {"findings": [...]} per design/02_agent_io_contracts.md.
"""

from pathlib import Path

from PIL import Image

from agents.base import call_gemini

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
            "severity": severity,
            "timestamp_start_sec": f.get("timestamp_start_sec"),
            "timestamp_end_sec": f.get("timestamp_end_sec"),
        })
    return out


def review_visual(keyframes: list[dict], content_type: str) -> dict:
    """
    Returns: {"findings": [...]}
    """
    prompt = _PROMPT_TEMPLATE.format(content_type=content_type)
    images = _load_images(keyframes)

    result = call_gemini(prompt, images=images)
    findings = _normalise_findings(result.get("findings", []))
    return {"findings": findings}
