"""
preprocessor/transcribe.py

Transcription with Gemini (gemini-3.1-pro-preview by default): one SDK, one key
pool, and Sinhala/English code-switching is handled by the prompt instead of a
language hint.

Audio is sent inline when it is small enough, otherwise through the Files API.

Returns:
{
  "text": "full transcript",
  "segments": [{"start": 0.0, "end": 3.2, "text": "...", "speaker": "S1", "confidence": "high"}],
  "language": "si|en|mixed",
  "model": "gemini-3.1-pro-preview",
  "warnings": []            # e.g. ["timestamps_unreliable"]
}

Timestamps are validated against the real audio duration; if they are invalid
they are set to None and the "timestamps_unreliable" warning is returned.
Timestamps are never invented.
"""

from __future__ import annotations

import json
import os
import subprocess
import time
import wave
from pathlib import Path

from google import genai
from google.genai import types

from agents.base import GeminiExhaustedError, _looks_like_rate_limit, _record_usage, resolve_model
from config.api_keys import GEMINI_KEY
from config.company_profile import get_profile
from worker.subprocess_flags import no_window_creationflags

COSMETICS_PROMPT_HINT = (
    "Cosmetics.lk beauty review: skincare, makeup, serum, cleanser, Anua, Cerave, "
    "La Roche-Posay, moisturiser, SPF, Sinhala English code-switching."
)



def prompt_hint() -> str:
    profile = get_profile()
    if profile is None:
        return COSMETICS_PROMPT_HINT
    return str(profile.get("transcript_hint") or "Sinhala English code-switching.")


INLINE_LIMIT_BYTES = 20 * 1024 * 1024
TIMESTAMP_TOLERANCE_SEC = 0.75
VALID_CONFIDENCE = ("low", "medium", "high")

PROMPT_TEMPLATE = """Transcribe the attached audio verbatim.

Rules:
- Keep Sinhala speech in Sinhala script and English words in English. Never translate.
- Mark unclear or inaudible parts as [inaudible].
- Keep brand and product names exactly as spoken (context: {hint}).
- Split the audio into short consecutive segments with start and end in seconds.
- Speaker tags are per video only: S1, S2, ... in order of first appearance.
- confidence is "low", "medium" or "high" for each segment.

Return ONLY this JSON:
{{
  "language": "si | en | mixed",
  "text": "the full transcript in reading order",
  "segments": [
    {{"start": 0.0, "end": 3.2, "text": "...", "speaker": "S1", "confidence": "high"}}
  ]
}}"""


class TranscriptionError(RuntimeError):
    """Raised when transcription cannot produce a usable result."""


class TranscriptionUnavailable(TranscriptionError):
    """The temporary test provider does not accept audio; skip without a transcript."""


AUDIO_UNSUPPORTED_MESSAGE = (
    "Test provider did not accept audio input; transcription skipped. "
    "No measured QC check depends on the transcript, but the intelligence and "
    "prediction narratives, transcript WER and the AI review finders (when on) are unavailable."
)



def _audio_duration_sec(audio_path: str) -> float | None:
    try:
        with wave.open(audio_path, "rb") as handle:
            return handle.getnframes() / float(handle.getframerate() or 1)
    except Exception:
        pass
    try:
        ffprobe = os.getenv("FFPROBE_PATH", "ffprobe")
        result = subprocess.run(
            [ffprobe, "-v", "error", "-show_entries", "format=duration",
             "-of", "default=noprint_wrappers=1:nokey=1", audio_path],
            capture_output=True, text=True, timeout=60,
            creationflags=no_window_creationflags(),
        )
        value = result.stdout.strip()
        return float(value) if value else None
    except Exception:
        return None


def _coerce_segments(raw_segments) -> list[dict]:
    segments = []
    for item in raw_segments or []:
        if not isinstance(item, dict):
            continue
        text = str(item.get("text", "")).strip()
        if not text:
            continue
        confidence = str(item.get("confidence", "")).lower()
        segments.append({
            "start": item.get("start"),
            "end": item.get("end"),
            "text": text,
            "speaker": item.get("speaker") or None,
            "confidence": confidence if confidence in VALID_CONFIDENCE else None,
        })
    return segments


def _timestamps_are_valid(segments: list[dict], duration: float | None) -> bool:
    if not segments:
        return True
    previous_start = None
    for segment in segments:
        start, end = segment.get("start"), segment.get("end")
        if not isinstance(start, (int, float)) or not isinstance(end, (int, float)):
            return False
        if start < 0 or end < start:
            return False
        if previous_start is not None and start < previous_start:
            return False
        if duration is not None and end > duration + TIMESTAMP_TOLERANCE_SEC:
            return False
        previous_start = start
    return True


def _audio_part(client, audio_path: str) -> tuple[types.Part, str | None]:
    """Inline for small files, Files API otherwise. Returns (part, uploaded_name)."""
    path = Path(audio_path)
    mime_type = "audio/wav" if path.suffix.lower() == ".wav" else "audio/mpeg"
    if path.stat().st_size <= INLINE_LIMIT_BYTES:
        return types.Part.from_bytes(data=path.read_bytes(), mime_type=mime_type), None
    # An open file, not the path: a non-ASCII file name (apostrophe, emoji) breaks the path upload.
    with path.open("rb") as handle:
        uploaded = client.files.upload(file=handle, config=types.UploadFileConfig(mime_type=mime_type))
    return types.Part.from_uri(file_uri=uploaded.uri, mime_type=uploaded.mime_type), uploaded.name


def _parse_transcript_payload(text: str, duration: float | None, model_name: str) -> dict:
    payload = json.loads(text)
    segments = _coerce_segments(payload.get("segments"))
    warnings: list[str] = []
    if not _timestamps_are_valid(segments, duration):
        for segment in segments:
            segment["start"] = None
            segment["end"] = None
        warnings.append("timestamps_unreliable")

    return {
        "text": str(payload.get("text", "")).strip(),
        "segments": segments,
        "language": payload.get("language"),
        "model": model_name,
        "warnings": warnings,
    }


def transcribe(audio_path: str, language_hint: str | None = None) -> dict:
    """Transcribe with Gemini. Raises GeminiExhaustedError when the key is out of quota."""
    if not Path(audio_path).exists():
        raise FileNotFoundError(f"Audio file not found: {audio_path}")

    model_name = resolve_model("transcribe")
    duration = _audio_duration_sec(audio_path)
    prompt = PROMPT_TEMPLATE.format(hint=prompt_hint())
    if language_hint:
        prompt += f"\nThe audio is mostly {language_hint}."

    last_error = None
    attempts = 3  # one key (GEMINI_API_KEY_VIDEO): three tries total

    for _ in range(attempts):
        key = GEMINI_KEY.get_key()
        uploaded_name = None
        try:
            client = genai.Client(api_key=key)
            part, uploaded_name = _audio_part(client, audio_path)
            response = client.models.generate_content(
                model=model_name,
                contents=[prompt, part],
                config=types.GenerateContentConfig(response_mime_type="application/json"),
            )
            # RUN 5 / Step 5: this call used to bypass the usage recorder entirely,
            # so a 200 response could cost money and leave no usage_events row (the
            # 06:44:05 transcription was invisible). Record it before parsing, so a
            # later parse failure still shows the spend.
            _record_usage(model_name, response, stage="transcribe")
            text = getattr(response, "text", None)
            if not text:
                raise TranscriptionError("Gemini returned no transcript text")
            return _parse_transcript_payload(text, duration, model_name)

        except (json.JSONDecodeError, TranscriptionError) as exc:
            last_error = exc
            time.sleep(1)
            continue
        except Exception as exc:
            if _looks_like_rate_limit(str(exc)):
                GEMINI_KEY.mark_rate_limited(key)
            else:
                time.sleep(1)
            last_error = exc
            continue
        finally:
            if uploaded_name:
                try:
                    genai.Client(api_key=key).files.delete(name=uploaded_name)
                except Exception:
                    pass

    raise GeminiExhaustedError(
        f"Transcription failed for {GEMINI_KEY.variable} "
        f"(provider=Gemini endpoint=generativelanguage.googleapis.com model={model_name}). "
        f"Last error: {last_error}"
    )

