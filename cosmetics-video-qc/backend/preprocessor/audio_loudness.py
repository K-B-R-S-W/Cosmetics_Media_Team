"""
preprocessor/audio_loudness.py

Measures voice vs music RMS levels in a video's audio track using pydub
and librosa. Returns measured signal values — this is deterministic,
not a Gemini guess (spec Section 4, design/02 Audio Agent contract).

Strategy:
  1. Extract audio to a temp WAV using ffmpeg.
  2. Load with pydub to measure overall RMS in dBFS.
  3. Use librosa's harmonic/percussive separation (HPSS) as a coarse
     voice-vs-music proxy: harmonic ≈ tonal music, percussive ≈ drums/beats,
     residual ≈ voice/speech. This is a good-enough heuristic for short
     cosmetics reels (which typically have a single voice over background music).
  4. Return {voice_rms_dbfs, music_rms_dbfs, voice_music_ratio_ok}.

The ratio_ok flag is True when voice_rms_dbfs - music_rms_dbfs >= threshold
(default -6 dB, configurable via AUDIO_VOICE_MUSIC_MIN_DIFF_DB env var).
"""

import math
import os
import subprocess
import tempfile

import numpy as np

FFMPEG_BIN = os.getenv("FFMPEG_PATH", "ffmpeg")
VOICE_MUSIC_THRESHOLD_DB = float(os.getenv("AUDIO_VOICE_MUSIC_MIN_DIFF_DB", "-6"))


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
    )


def analyze_loudness(video_path: str) -> dict:
    """
    Returns:
    {
        "voice_rms_dbfs":      float,
        "music_rms_dbfs":      float,
        "voice_music_ratio_ok": bool
    }
    """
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
        }

    finally:
        if os.path.exists(wav_path):
            os.unlink(wav_path)
