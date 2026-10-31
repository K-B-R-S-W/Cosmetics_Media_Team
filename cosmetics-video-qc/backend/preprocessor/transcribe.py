"""
preprocessor/transcribe.py

Transcription via Groq's hosted whisper-large-v3-turbo endpoint, replacing
local Whisper entirely. This removes the CPU-latency trap (30-60s for a
30s clip on CPU) since transcription is now a fast hosted API call, and
lets us drop the WHISPER_MODEL_SIZE / device-selection concerns altogether.

Falls back across GROQ_API_KEY_1..5 on rate-limit errors.

Note: whisper-large-v3-turbo trades a small amount of accuracy for speed
vs whisper-large-v3. If Sinhala-English code-switching accuracy (open item
in design/06 and design/07) turns out worse on -turbo, swap MODEL below to
"whisper-large-v3" — same API, same key pool, one-line change.
"""

import os
import time

from groq import Groq

from config.api_keys import GROQ_POOL

MODEL = os.getenv("GROQ_WHISPER_MODEL", "whisper-large-v3")
COSMETICS_PROMPT_HINT = (
    "Cosmetics.lk beauty review: skincare, makeup, serum, cleanser, Anua, Cerave, "
    "La Roche-Posay, moisturiser, SPF, Sinhala English code-switching."
)
MAX_ATTEMPTS = max(2, len(GROQ_POOL.keys) * 2)


class GroqExhaustedError(RuntimeError):
    """Raised when every configured Groq account is out of quota."""


def _looks_like_rate_limit(msg: str) -> bool:
    msg = msg.lower()
    return "429" in msg or "rate" in msg or "quota" in msg


def transcribe(audio_path: str, language_hint: str | None = None) -> dict:
    """
    Returns:
    {
      "text": "full transcript",
      "segments": [{"start": 0.0, "end": 3.2, "text": "..."}, ...]
    }
    Matches the shape expected in the Preprocessor output contract (design/02).
    """
    last_error = None

    for attempt in range(MAX_ATTEMPTS):
        key = GROQ_POOL.get_key()
        client = Groq(api_key=key)

        try:
            with open(audio_path, "rb") as f:
                kwargs = dict(
                    file=(os.path.basename(audio_path), f.read()),
                    model=MODEL,
                    response_format="verbose_json",
                    timestamp_granularities=["segment"],
                )
                # Leave language unset (auto-detect) unless explicitly forced —
                # matches the WHISPER_FORCE_LANGUAGE reasoning in design/07:
                # pinning 'si' can hurt accuracy on English-only segments
                # (brand names, CTAs).
                if language_hint:
                    kwargs["language"] = language_hint

                result = client.audio.transcriptions.create(**kwargs)

            def _get(seg, field):
                # Groq SDK may return segments as dicts or objects depending
                # on version — handle both rather than assuming.
                return seg[field] if isinstance(seg, dict) else getattr(seg, field)

            segments = [
                {"start": _get(s, "start"), "end": _get(s, "end"), "text": _get(s, "text").strip()}
                for s in (getattr(result, "segments", None) or [])
            ]
            return {"text": result.text.strip(), "segments": segments}

        except Exception as e:
            msg = str(e)
            if _looks_like_rate_limit(msg):
                GROQ_POOL.mark_rate_limited(key)
            else:
                time.sleep(1)
            last_error = e
            continue

    raise GroqExhaustedError(
        f"All {len(GROQ_POOL.keys)} Groq accounts failed or are out of quota. "
        f"Last error: {last_error}"
    )
