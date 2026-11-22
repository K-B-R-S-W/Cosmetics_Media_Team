"""AI finder suggestions, kept apart from measured QC findings.

A suggestion is what an AI reviewer thought it saw. It is never a measured
check, never a FIX/CHECK count, never part of the verdict and never a reason to
lock the forecast. Each suggestion must carry a timestamp and evidence text;
anything that does not is dropped rather than shown as an unsupported claim.
"""

from __future__ import annotations

from typing import Any

AI_SUGGESTION_LABEL = "AI suggestion (not measured)"
AI_FINDER_STAGES = ("visual_review", "brand_review", "audio_review")
AI_FINDERS_MAX_COST_ENV = "AI_FINDERS_MAX_COST_USD"
DEFAULT_AI_FINDERS_MAX_COST_USD = 0.30


def _timestamp(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if number != number or number in (float("inf"), float("-inf")) or number < 0:
        return None
    return round(number, 3)


def _text(value: Any) -> str | None:
    if isinstance(value, str):
        text = value.strip()
        return text or None
    if isinstance(value, dict):
        for key in ("text", "quote", "description", "value"):
            text = _text(value.get(key))
            if text:
                return text
    if isinstance(value, (list, tuple)):
        parts = [part for part in (_text(item) for item in value) if part]
        return "; ".join(parts) or None
    return None


def evidence_text(finding: dict[str, Any]) -> str | None:
    """The model's own evidence for a suggestion, never invented by us."""
    for key in ("evidence", "quote", "description"):
        text = _text(finding.get(key))
        if text:
            return text
    return None


def build_ai_suggestions(
    findings: Any,
    *,
    agent: str,
    model: str | None = None,
) -> list[dict[str, Any]]:
    """Normalise one finder's findings into suggestions, dropping ungrounded ones."""
    out: list[dict[str, Any]] = []
    if not isinstance(findings, list):
        return out
    for index, finding in enumerate(findings):
        if not isinstance(finding, dict):
            continue
        if str(finding.get("source") or "") == "measured_loudness":
            continue
        start = _timestamp(finding.get("timestamp_start_sec"))
        if start is None:
            continue
        evidence = evidence_text(finding)
        if not evidence:
            continue
        end = _timestamp(finding.get("timestamp_end_sec"))
        title = str(finding.get("title") or "AI suggestion").strip() or "AI suggestion"
        out.append({
            "id": f"ai-{agent}-{index + 1}",
            "source": "ai_finder",
            "agent": agent,
            "model": str(model) if model else None,
            "measured": False,
            "label": AI_SUGGESTION_LABEL,
            "title": title,
            "evidence": evidence,
            "timestamp_start_sec": start,
            "timestamp_end_sec": end,
        })
    return out
