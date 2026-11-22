"""AI finder suggestions, kept apart from measured QC findings.

A suggestion is what an AI reviewer thought it saw. It is never a measured
check, never a FIX/CHECK count, never part of the verdict and never a reason to
lock the forecast. Each suggestion must carry a timestamp and evidence text;
anything that does not is dropped rather than shown as an unsupported claim.
"""

from __future__ import annotations

import os
import re
from typing import Any

AI_SUGGESTION_LABEL = "AI suggestion (not measured)"
AI_FINDER_STAGES = ("visual_review", "brand_review", "audio_review")
MAX_SUGGESTIONS_PER_REVIEWER = 5
AI_FINDERS_MAX_COST_ENV = "AI_FINDERS_MAX_COST_USD"
DEFAULT_AI_FINDERS_MAX_COST_USD = 0.30


def ai_finders_max_cost_usd() -> float:
    """Per-job finder spend cap; a bad value falls back to the $0.30 default."""
    raw = (os.getenv(AI_FINDERS_MAX_COST_ENV) or "").strip()
    if not raw:
        return DEFAULT_AI_FINDERS_MAX_COST_USD
    try:
        value = float(raw)
    except ValueError:
        return DEFAULT_AI_FINDERS_MAX_COST_USD
    if value != value or value in (float("inf"), float("-inf")) or value < 0:
        return DEFAULT_AI_FINDERS_MAX_COST_USD
    return value

# Categories a finder must never raise: deterministic checks already own them.
# Both the prompts and this post-filter enforce the rule, so a model that ignores
# the prompt still cannot turn these into suggestions.
NEVER_RAISE_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("price", re.compile(
        r"\bprice(?:s|d|ing)?\b|\bpricing\b|\brs\.?\s*\d|\blkr\b|\b\d+(?:\.\d+)?\s*(?:lkr|rs)\b"
        r"|\b(?:usd|us\$)\b|\$\s*\d|\bdiscount(?:ed|s)?\b|රුපියල්|රු\.?\s*\d",
        re.IGNORECASE,
    )),
    ("cta", re.compile(
        r"\bcta\b|call[-\s]?to[-\s]?action|\b(?:shop|buy|order)\s+now\b"
        r"|\blink\s+in\s+bio\b|\bswipe\s+up\b|\bclick\s+here\b",
        re.IGNORECASE,
    )),
    ("product_covered_by_overlay", re.compile(
        r"(?:product|logo|label|packshot|bottle|tube|jar)[^.]{0,80}"
        r"(?:cover(?:ed|s|ing)?|obscur(?:ed|es|ing)|hid(?:den|es|ing)|block(?:ed|s|ing)|behind)"
        r"[^.]{0,40}(?:overlay|text|graphic|sticker|caption|subtitle)"
        r"|(?:overlay|text|graphic|sticker|caption|subtitle)[^.]{0,80}"
        r"(?:cover(?:ed|s|ing)?|obscur(?:ed|es|ing)|hid(?:den|es|ing)|block(?:ed|s|ing))"
        r"[^.]{0,40}(?:product|logo|label|packshot|bottle|tube|jar)",
        re.IGNORECASE,
    )),
    ("best_solution_claim", re.compile(
        r"\bbest\s+(?:solution|product|choice|brand|option)\b|\bno\.?\s*1\b"
        r"|\bnumber\s+one\b|\bworld'?s\s+best\b|\bguaranteed\b",
        re.IGNORECASE,
    )),
    ("transcript_event", re.compile(
        r"\btranscript\b|\b(?:voice[-\s]?over|voiceover|narration|narrator|spoken|says|said|dialogue)\b",
        re.IGNORECASE,
    )),
    ("camera_move", re.compile(
        r"\bcamera\s+(?:move|movement|motion|pan|zoom|tilt|shake|tracking|dolly|push|pull)\b"
        r"|\b(?:zoom|pan|tilt|dolly|tracking)[-\s]?(?:in|out|left|right|up|down)?\b"
        r"|\bhandheld\b|\bcamera\s+shake\b",
        re.IGNORECASE,
    )),
)


def never_raise_reason(text: Any) -> str | None:
    """The forbidden category this text matches, or None when it is allowed."""
    value = str(text or "")
    for category, pattern in NEVER_RAISE_RULES:
        if pattern.search(value):
            return category
    return None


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


def build_ai_suggestions_with_drops(
    findings: Any,
    *,
    agent: str,
    model: str | None = None,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Normalise one finder's findings into suggestions plus per-reason drop counts."""
    out: list[dict[str, Any]] = []
    dropped: dict[str, int] = {}

    def drop(reason: str) -> None:
        dropped[reason] = dropped.get(reason, 0) + 1

    if not isinstance(findings, list):
        return out, dropped
    for finding in findings:
        if not isinstance(finding, dict):
            continue
        if str(finding.get("source") or "") == "measured_loudness":
            continue
        start = _timestamp(finding.get("timestamp_start_sec"))
        if start is None:
            drop("no_timestamp")
            continue
        evidence = evidence_text(finding)
        if not evidence:
            drop("no_evidence")
            continue
        title = str(finding.get("title") or "AI suggestion").strip() or "AI suggestion"
        description = _text(finding.get("description")) or ""
        forbidden = never_raise_reason(" ".join((title, description, evidence)))
        if forbidden:
            drop(forbidden)
            continue
        if len(out) >= MAX_SUGGESTIONS_PER_REVIEWER:
            drop("over_limit")
            continue
        end = _timestamp(finding.get("timestamp_end_sec"))
        out.append({
            "id": f"ai-{agent}-{len(out) + 1}",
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
    return out, dropped


def build_ai_suggestions(
    findings: Any,
    *,
    agent: str,
    model: str | None = None,
) -> list[dict[str, Any]]:
    """The suggestion list, kept for callers that do not need the drop audit."""
    return build_ai_suggestions_with_drops(findings, agent=agent, model=model)[0]

