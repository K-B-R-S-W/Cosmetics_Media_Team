"""
preprocessor/audio_loudness.py

Measures loudness in a video's audio track. Everything here is deterministic
(ffmpeg), never a Gemini guess (spec Section 4, design/02 Audio Agent contract).

EBU R128 integrated loudness, loudness range and true peak come from ffmpeg's
`loudnorm=print_format=json` filter (`measure_loudness`). These are the numbers the
report shows; when the measurement fails the fields stay None and `lufs_reason`
explains why ("not measured", never invented).

The voice-vs-music estimate that used to live here (librosa HPSS) was removed: on 25
owner-labelled clips it could not tell a clear voice from a buried one and it reported a
voice level on clips with no voice. Voice vs music is now measured from separated audio in
`preprocessor/voice_music.py`.
"""

import json
import math
import os
import subprocess

from worker.subprocess_flags import no_window_creationflags

FFMPEG_BIN = os.getenv("FFMPEG_PATH", "ffmpeg")


def _parse_loudnorm_json(stderr: str) -> dict | None:
    """Extract the JSON block that `loudnorm=print_format=json` prints on stderr."""
    if not stderr:
        return None
    start = stderr.rfind("{")
    end = stderr.rfind("}")
    if start == -1 or end <= start:
        return None
    blob = stderr[start:end + 1]
    if "input_i" not in blob:
        return None
    try:
        payload = json.loads(blob)
    except json.JSONDecodeError:
        return None
    return payload if isinstance(payload, dict) else None


def _to_float(value) -> float | None:
    """Parse a loudnorm value; "-inf" (silence) and junk become None."""
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if math.isnan(number) or math.isinf(number):
        return None
    return number


def measure_loudness(video_or_wav: str) -> dict:
    """EBU R128 loudness of a video or wav file via ffmpeg's loudnorm filter.

    Returns:
    {
        "lufs_integrated": float | None,   # integrated loudness (LUFS)
        "lra":             float | None,   # loudness range (LU)
        "true_peak_dbtp":  float | None,   # true peak (dBTP)
        "lufs_measured":   bool,
        "lufs_reason":     str | None      # why it is not measured
    }

    Silence (or a file with no audio track) is reported as not measured; a
    number is never invented.
    """
    result = {
        "lufs_integrated": None,
        "lra": None,
        "true_peak_dbtp": None,
        "lufs_measured": False,
        "lufs_reason": None,
    }
    if not os.path.exists(video_or_wav):
        result["lufs_reason"] = "file_not_found"
        return result

    cmd = [
        FFMPEG_BIN, "-hide_banner", "-nostats",
        "-i", video_or_wav,
        "-af", "loudnorm=print_format=json",
        "-f", "null", "-",
    ]
    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=no_window_creationflags(),
        )
    except (OSError, subprocess.SubprocessError) as exc:
        result["lufs_reason"] = f"ffmpeg_error: {type(exc).__name__}"
        return result

    payload = _parse_loudnorm_json(proc.stderr or "")
    if payload is None:
        result["lufs_reason"] = "ffmpeg_failed" if proc.returncode != 0 else "loudnorm_json_missing"
        return result

    integrated = _to_float(payload.get("input_i"))
    if integrated is None:
        result["lufs_reason"] = "silence_or_no_audio"
        return result

    result["lufs_integrated"] = round(integrated, 1)
    lra = _to_float(payload.get("input_lra"))
    peak = _to_float(payload.get("input_tp"))
    result["lra"] = round(lra, 1) if lra is not None else None
    result["true_peak_dbtp"] = round(peak, 1) if peak is not None else None
    result["lufs_measured"] = True
    return result



def analyze_loudness(video_path: str) -> dict:
    """EBU R128 loudness for the report (see `measure_loudness` for the keys).

    Kept as the single entry point the worker calls. It no longer returns any voice/music
    estimate; that comes from `preprocessor.voice_music.measure_voice_music`.
    """
    return measure_loudness(video_path)
