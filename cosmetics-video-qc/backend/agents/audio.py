"""
agents/audio.py

Audio QC agent: one Gemini call that reviews the transcript for unverified claims,
confusing explanation and a missing CTA.

There is no "voice drowned by music" rule here any more. The old rule used an HPSS estimate that
could not tell a clear voice from a buried one (calibration over 25 owner-labelled clips). The voice
vs music level is now measured from separated audio (`preprocessor/voice_music.py`) and shown as a
fact in the report; it is not a finding until it can be calibrated against clips heard as drowned.

Output: {"findings": [...], "warnings": [...]}. A response whose shape we cannot use
is a warning (``audio_response_invalid_shape``), never a silent empty list (P3.3 B1).
"""

import logging
from pathlib import Path

from config.company_profile import localise
from agents.base import call_gemini

logger = logging.getLogger("agents.audio")

PROMPT_PATH = Path(__file__).parent.parent / "prompts" / "audio_prompt.txt"
_PROMPT_TEMPLATE = PROMPT_PATH.read_text(encoding="utf-8")

INVALID_SHAPE_WARNING = "audio_response_invalid_shape"


def _format_segment_time(value) -> str:
    """A segment timestamp for the prompt; "?" when the transcriber left it null.

    transcribe_gemini sets segment start/end to None when its timestamps are
    unreliable, so formatting them with :.1f used to crash the whole review.
    """
    try:
        return f"{float(value):.1f}s"
    except (TypeError, ValueError):
        return "?"


def _extract_findings(result) -> tuple[list | None, str | None]:
    """Return (raw_findings, warning). A warning means the shape was unusable."""
    if isinstance(result, list):
        return result, None
    if isinstance(result, dict) and isinstance(result.get("findings"), list):
        return result["findings"], None
    return None, INVALID_SHAPE_WARNING


def _normalise_findings(raw_findings: list, agent_name: str = "audio") -> list:
    valid_severities = {"must_fix", "recommended", "strategic"}
    out = []
    for f in raw_findings:
        if not isinstance(f, dict):
            continue
        severity = f.get("severity", "recommended")
        if severity not in valid_severities:
            severity = "recommended"
        out.append({
            "agent": agent_name,
            "title": str(f.get("title", "Audio finding")),
            "description": str(f.get("description", "")),
            "evidence": str(f.get("evidence") or f.get("description", "")),
            "severity": severity,
            "timestamp_start_sec": f.get("timestamp_start_sec"),
            "timestamp_end_sec": f.get("timestamp_end_sec"),
        })
    return out


def review_audio(transcript: dict, loudness: dict, content_type: str = "product",
                 measured_facts: str = "") -> dict:
    """
    transcript: {"text": str, "segments": [{"start", "end", "text"}, ...]}
    loudness:   loudness facts (kept for the call signature; no finding is derived from it)
    content_type: from Classifier (changes the prompt — e.g. missing CTA only flagged for "product")

    Returns: {"findings": [...]}
    """
    # Format segments as readable text for the prompt
    segments_text = "\n".join(
        f"[{_format_segment_time(s.get('start'))} – {_format_segment_time(s.get('end'))}] {s.get('text')}"
        for s in transcript.get("segments", [])
        if isinstance(s, dict)
    ) or transcript.get("text", "(no transcript)")

    prompt = localise(_PROMPT_TEMPLATE, for_format=True).format(
        content_type=content_type,
        transcript_segments=segments_text,
        measured_facts=measured_facts or "(none measured)",
    )

    result = call_gemini(prompt, usage_stage="audio_review")
    raw_findings, warning = _extract_findings(result)
    warnings: list[str] = []
    if warning is not None:
        # Fail closed: warn instead of returning an empty list silently (P3.3 B1).
        logger.warning(
            "Audio review returned an unusable response shape (%s)", type(result).__name__
        )
        warnings.append(warning)
        findings: list[dict] = []
    else:
        findings = _normalise_findings(raw_findings)

    return {"findings": findings, "warnings": warnings}
