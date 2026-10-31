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

Output: {"findings": [...]}
"""

import os
from pathlib import Path

from agents.base import call_gemini

PROMPT_PATH = Path(__file__).parent.parent / "prompts" / "audio_prompt.txt"
_PROMPT_TEMPLATE = PROMPT_PATH.read_text(encoding="utf-8")

VOICE_MUSIC_THRESHOLD_DB = float(os.getenv("AUDIO_VOICE_MUSIC_MIN_DIFF_DB", "-6"))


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
            "severity": severity,
            "timestamp_start_sec": f.get("timestamp_start_sec"),
            "timestamp_end_sec": f.get("timestamp_end_sec"),
        })
    return out


def review_audio(transcript: dict, loudness: dict, content_type: str = "product") -> dict:
    """
    transcript: {"text": str, "segments": [{"start", "end", "text"}, ...]}
    loudness:   {"voice_rms_dbfs": float, "music_rms_dbfs": float, "voice_music_ratio_ok": bool}
    content_type: from Classifier (changes the prompt — e.g. missing CTA only flagged for "product")

    Returns: {"findings": [...]}
    """
    # Format segments as readable text for the prompt
    segments_text = "\n".join(
        f"[{s['start']:.1f}s – {s['end']:.1f}s] {s['text']}"
        for s in transcript.get("segments", [])
    ) or transcript.get("text", "(no transcript)")

    prompt = _PROMPT_TEMPLATE.format(
        content_type=content_type,
        transcript_segments=segments_text,
    )

    result = call_gemini(prompt)
    findings = _normalise_findings(result.get("findings", []))

    # ── Deterministic loudness finding (not an LLM call) ───────────────────────
    if not loudness.get("voice_music_ratio_ok", True):
        vr = loudness.get("voice_rms_dbfs", 0.0)
        mr = loudness.get("music_rms_dbfs", 0.0)
        findings.append({
            "agent": "audio",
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

    return {"findings": findings}
