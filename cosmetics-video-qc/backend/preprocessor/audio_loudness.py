"""
preprocessor/audio_loudness.py

Measures loudness in a video's audio track. Everything here is deterministic
(ffmpeg/librosa), never a Gemini guess (spec Section 4, design/02 Audio Agent
contract).

Strategy:
  1. EBU R128 integrated loudness, loudness range and true peak via ffmpeg's
     `loudnorm=print_format=json` filter (`measure_loudness`). These are the
     numbers the report shows; when the measurement fails the fields stay
     None and `lufs_reason` explains why ("not measured", never invented).
  2. Extract audio to a temp WAV using ffmpeg.
  3. Load with librosa to measure voice vs music RMS in dBFS.
  4. Use librosa's harmonic/percussive separation (HPSS) as a coarse
     voice-vs-music proxy: harmonic ≈ tonal music, percussive ≈ drums/beats,
     residual ≈ voice/speech. This is a good-enough heuristic for short
     cosmetics reels (which typically have a single voice over background music).
  5. Return {voice_rms_dbfs, music_rms_dbfs, voice_music_ratio_ok} (estimates)
     plus {lufs_integrated, lra, true_peak_dbtp, lufs_measured, lufs_reason}.

The ratio_ok flag is True when voice_rms_dbfs - music_rms_dbfs >= threshold
(default -6 dB, configurable via AUDIO_VOICE_MUSIC_MIN_DIFF_DB env var).
"""

import json
import math
import os
import subprocess
import tempfile

import numpy as np

from agents.rules_compat import VOICE_MUSIC_ENV, load_compat_rules, voice_music_min_diff_db
from worker.subprocess_flags import no_window_creationflags

FFMPEG_BIN = os.getenv("FFMPEG_PATH", "ffmpeg")


def _threshold_db() -> float:
    """The voice-over-music margin, env first then the stored rules (W1).

    ``AUDIO_VOICE_MUSIC_MIN_DIFF_DB`` keeps winning when set, so a deployment can
    override without a config change. Otherwise the stored rules are read through
    the one compatibility parser, which accepts both "-6" and "+6.0 dB".
    """
    raw = (os.getenv(VOICE_MUSIC_ENV) or "").strip()
    if raw:
        return float(raw)
    return voice_music_min_diff_db(load_compat_rules())


VOICE_MUSIC_THRESHOLD_DB = _threshold_db()


def _rms_dbfs(samples: np.ndarray) -> float:
    """Convert a numpy float array of audio samples to dBFS RMS."""
    rms = float(np.sqrt(np.mean(samples ** 2)))
    if rms < 1e-10:
        return -96.0  # silence floor
    return 20 * math.log10(rms)


def _extract_wav(video_path: str, wav_path: str):
    """Extract mono 22050 Hz WAV from video using ffmpeg."""
    subprocess.run(
        [
            FFMPEG_BIN, "-y",
            "-i", video_path,
            "-ac", "1",          # mono
            "-ar", "22050",      # 22 kHz — matches librosa default sr
            "-vn",               # no video
            wav_path,
        ],
        capture_output=True,
        check=True,
        creationflags=no_window_creationflags(),
    )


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
    """
    Returns:
    {
        "voice_rms_dbfs":      float,          # estimate (HPSS residual)
        "music_rms_dbfs":      float,          # estimate (HPSS harmonic)
        "voice_music_ratio_ok": bool,
        "lufs_integrated":     float | None,   # EBU R128, None when not measured
        "lra":                 float | None,
        "true_peak_dbtp":      float | None,
        "lufs_measured":       bool,
        "lufs_reason":         str | None
    }
    """
    lufs = measure_loudness(video_path)

    try:
        import librosa
    except ImportError:
        raise ImportError("librosa is required: pip install librosa")

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        wav_path = tmp.name

    try:
        _extract_wav(video_path, wav_path)

        # Load audio — librosa returns float32 samples in [-1, 1]
        y, sr = librosa.load(wav_path, sr=22050, mono=True)

        # HPSS: harmonic = tonal (music), percussive = beats
        # Voice/speech ends up spread across both but dominates the residual.
        # For a coarse voice-vs-music split this is acceptable for short reels.
        y_harmonic, y_percussive = librosa.effects.hpss(y)
        y_music = y_harmonic     # tonal / melodic = music proxy
        y_voice = y - y_music    # residual = voice + percussion proxy

        voice_rms = _rms_dbfs(y_voice)
        music_rms = _rms_dbfs(y_music)

        ratio_ok = (voice_rms - music_rms) >= VOICE_MUSIC_THRESHOLD_DB

        return {
            "voice_rms_dbfs":      round(voice_rms, 2),
            "music_rms_dbfs":      round(music_rms, 2),
            "voice_music_ratio_ok": ratio_ok,
            **lufs,
        }

    finally:
        if os.path.exists(wav_path):
            os.unlink(wav_path)

