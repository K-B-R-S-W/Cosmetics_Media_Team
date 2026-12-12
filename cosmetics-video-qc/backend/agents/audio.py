"""
agents/audio.py

Audio QC agent — two parts per design/02_agent_io_contracts.md:

1. Gemini call (transcript reasoning):
   Reviews the transcript for unverified claims, confusing explanation,
   missing CTA. This is the LLM portion.

2. Deterministic loudness check (measured signal):
   voice_rms_dbfs - music_rms_dbfs < threshold → flag "Voice drowned by music".
   This is NOT asked of Gemini — it's a rule applied to the pre-computed
   pydub/librosa numbers. Appended to the findings array after the Gemini call.

Output: {"findings": [...], "warnings": [...]}. A response whose shape we cannot use
is a warning (``audio_response_invalid_shape``), never a silent empty list (P3.3 B1).
"""

import logging
import os
from pathlib import Path

from agents.base import call_gemini
from agents.rules_compat import VOICE_MUSIC_ENV, load_compat_rules, voice_music_min_diff_db

logger = logging.getLogger("agents.audio")

PROMPT_PATH = Path(__file__).parent.parent / "prompts" / "audio_prompt.txt"
_PROMPT_TEMPLATE = PROMPT_PATH.read_text(encoding="utf-8")

INVALID_SHAPE_WARNING = "audio_response_invalid_shape"


def _threshold_db() -> float:
    """The voice-over-music margin, env first then the stored rules (W1).

    Accepts both stored forms ("-6" and the live "+6.0 dB" headroom wording) via
    the single compatibility parser, so the comparison cannot invert silently.
    """
    raw = (os.getenv(VOICE_MUSIC_ENV) or "").strip()
    if raw:
        return float(raw)
    return voice_music_min_diff_db(load_compat_rules())


VOICE_MUSIC_THRESHOLD_DB = _threshold_db()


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
    loudness:   {"voice_rms_dbfs": float, "music_rms_dbfs": float, "voice_music_ratio_ok": bool}
    content_type: from Classifier (changes the prompt — e.g. missing CTA only flagged for "product")

    Returns: {"findings": [...]}
    """
    # Format segments as readable text for the prompt
    segments_text = "\n".join(
        f"[{_format_segment_time(s.get('start'))} – {_format_segment_time(s.get('end'))}] {s.get('text')}"
        for s in transcript.get("segments", [])
        if isinstance(s, dict)
    ) or transcript.get("text", "(no transcript)")

    prompt = _PROMPT_TEMPLATE.format(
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

    # ── Deterministic loudness finding (not an LLM call) ───────────────────────
    if not loudness.get("voice_music_ratio_ok", True):
        vr = loudness.get("voice_rms_dbfs", 0.0)
        mr = loudness.get("music_rms_dbfs", 0.0)
        findings.append({
            "agent": "audio",
            "source": "measured_loudness",
            "title": "Voice drowned by music",
            "description": (
                f"Voice RMS ({vr:.1f} dBFS) is lower than music RMS ({mr:.1f} dBFS) "
                f"by {abs(vr - mr):.1f} dB — music is louder than the spoken content. "
                f"Threshold: voice must be ≥{abs(VOICE_MUSIC_THRESHOLD_DB):.0f} dB above music."
            ),
            "severity": "recommended",
            "timestamp_start_sec": None,
            "timestamp_end_sec": None,
        })

    return {"findings": findings, "warnings": warnings}
