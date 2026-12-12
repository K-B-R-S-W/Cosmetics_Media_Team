"""
preprocessor/voice_music.py

Voice versus music level, measured from separated audio (spec: never a Gemini guess).

Why this exists: the old HPSS estimate in `audio_loudness.py` could not tell a clear voice
from a buried one (calibration over 25 owner-labelled clips, see `eval/voice_music_calibration.py`),
and it reported a voice level even on clips that have no voice. Here a source-separation model
(demucs `htdemucs`) splits the track into a voice stem and everything else, and the levels are
read from those stems while the voice is active.

What it reports (all informational, none of it is a verdict):
  - voice_present            a voice exists (>= 5 s and >= 10 % of the runtime)
  - voice_active_pct         share of the runtime where the voice is active
  - voice_dbfs / music_dbfs  stem levels over the voice-active frames
  - voice_minus_music_db     how far the voice sits above (+) or below (-) the music
  - music_within_6db_pct     share of voice-active moments where music is within 6 dB of the voice

The calibration found no level measure that reproduces the owner's "clear" vs "slightly buried"
labels, so no pass/fail threshold exists. When separation is off or not installed the result is
`{"measured": False, "reason": ...}`; numbers are never invented.

Setting: AUDIO_VOICE_MUSIC_SEPARATION=on enables it (default off: it needs torch + demucs).
"""

from __future__ import annotations

import logging
import os
import subprocess
import tempfile
from collections.abc import Callable

import numpy as np

from config.env_numbers import env_bool, env_int
from worker.subprocess_flags import no_window_creationflags

logger = logging.getLogger(__name__)

FFMPEG_BIN = os.getenv("FFMPEG_PATH", "ffmpeg")
METHOD = "demucs_htdemucs"
SAMPLE_RATE = 44100
FRAME_SEC = 0.05
ACTIVE_BELOW_P95_DB = 20.0     # a frame is "voice active" within this many dB of the voice's own loud level
ACTIVE_FLOOR_DB = -40.0        # ...and above this absolute floor: real speech here sits at -11..-24 dBFS, stray stem bleed at -50 or lower
MIN_ACTIVE_FRAMES = 20         # fewer active frames than this means the level is not trustworthy
VOICE_PRESENT_MIN_SEC = 5.0
VOICE_PRESENT_MIN_PCT = 10.0
COMPETE_DB = 6.0               # "music within 6 dB of the voice"

Separator = Callable[[np.ndarray, int], "tuple[np.ndarray, np.ndarray]"]


def separation_enabled() -> bool:
    return env_bool("AUDIO_VOICE_MUSIC_SEPARATION", False)


def _not_measured(reason: str) -> dict:
    return {"measured": False, "reason": reason, "method": METHOD}


def _frame_db(signal: np.ndarray, frame: int) -> np.ndarray:
    n = len(signal) // frame
    if n == 0:
        return np.zeros(0)
    frames = signal[: n * frame].reshape(n, frame)
    return 10.0 * np.log10((frames.astype(np.float64) ** 2).mean(axis=1) + 1e-12)


def summarise_stems(voice: np.ndarray, music: np.ndarray, sample_rate: int) -> dict:
    """Levels from a voice stem and a music stem (mono float arrays of the same length).

    Pure numpy, no model: this is the part that is unit-tested on synthetic audio.
    """
    frame = max(1, int(FRAME_SEC * sample_rate))
    n = min(len(voice), len(music)) // frame
    duration = min(len(voice), len(music)) / float(sample_rate) if sample_rate else 0.0
    if n == 0 or duration <= 0:
        return _not_measured("no_audio")
    voice_db = _frame_db(voice[: n * frame], frame)
    music_db = _frame_db(music[: n * frame], frame)

    active = (voice_db > np.percentile(voice_db, 95) - ACTIVE_BELOW_P95_DB) & (voice_db > ACTIVE_FLOOR_DB)
    active_sec = float(active.sum()) * FRAME_SEC
    active_pct = 100.0 * float(active.sum()) / n
    present = active_sec >= VOICE_PRESENT_MIN_SEC and active_pct >= VOICE_PRESENT_MIN_PCT

    result = {
        "measured": True,
        "reason": None,
        "method": METHOD,
        "voice_present": bool(present),
        "voice_active_pct": round(active_pct, 1),
        "voice_active_sec": round(active_sec, 1),
        "voice_dbfs": None,
        "music_dbfs": None,
        "voice_minus_music_db": None,
        "music_within_6db_pct": None,
    }
    if not present or int(active.sum()) < MIN_ACTIVE_FRAMES:
        return result

    voice_power = float((voice[: n * frame].reshape(n, frame)[active].astype(np.float64) ** 2).mean())
    music_power = float((music[: n * frame].reshape(n, frame)[active].astype(np.float64) ** 2).mean())
    v_db = 10.0 * np.log10(voice_power + 1e-12)
    m_db = 10.0 * np.log10(music_power + 1e-12)
    gap = (voice_db[active] - music_db[active])
    result.update(
        voice_dbfs=round(float(v_db), 1),
        music_dbfs=round(float(m_db), 1),
        voice_minus_music_db=round(float(v_db - m_db), 1),
        music_within_6db_pct=round(100.0 * float((gap < COMPETE_DB).mean()), 1),
    )
    return result


def _demucs_separator() -> Separator:
    """Load htdemucs lazily; raises ImportError when torch/demucs are not installed."""
    import torch
    from demucs.apply import apply_model
    from demucs.pretrained import get_model

    torch.set_num_threads(env_int("AUDIO_VOICE_MUSIC_THREADS", 4, minimum=1))
    model = get_model("htdemucs").to("cpu").eval()
    vocals = model.sources.index("vocals")

    def separate(stereo: np.ndarray, sample_rate: int) -> tuple[np.ndarray, np.ndarray]:
        wave = torch.from_numpy(stereo.T.astype(np.float32))
        ref = wave.mean(0)
        wave = (wave - ref.mean()) / (ref.std() + 1e-8)
        with torch.no_grad():
            out = apply_model(model, wave[None], split=True, overlap=0.1, progress=False)[0]
        out = out * (ref.std() + 1e-8) + ref.mean()
        voice = out[vocals].mean(0).numpy()
        music = (out.sum(0) - out[vocals]).mean(0).numpy()
        return voice, music

    return separate


def _extract_stereo(video_path: str, wav_path: str) -> None:
    subprocess.run(
        [FFMPEG_BIN, "-y", "-i", video_path, "-vn", "-ac", "2", "-ar", str(SAMPLE_RATE), wav_path],
        capture_output=True,
        check=True,
        creationflags=no_window_creationflags(),
    )


def measure_voice_music(video_path: str, *, separator: Separator | None = None) -> dict:
    """Voice vs music levels for a video, or `{"measured": False, "reason": ...}`.

    `separator` is injectable so tests never need torch: it takes a (samples, 2) float array and
    the sample rate and returns (voice, music) mono arrays.
    """
    if separator is None:
        if not separation_enabled():
            return _not_measured("disabled")
        try:
            separator = _demucs_separator()
        except ImportError:
            return _not_measured("not_installed")
        except Exception as exc:  # model load failure must not fail the analysis
            logger.warning("voice/music separation model unavailable: %s", exc)
            return _not_measured("model_unavailable")

    import soundfile as sf

    max_sec = env_int("AUDIO_VOICE_MUSIC_MAX_SEC", 180, minimum=1)
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        wav_path = tmp.name
    try:
        try:
            _extract_stereo(video_path, wav_path)
        except (subprocess.CalledProcessError, FileNotFoundError, OSError):
            return _not_measured("no_audio")
        try:
            samples, rate = sf.read(wav_path, dtype="float32", always_2d=True)
        except Exception:
            return _not_measured("no_audio")
        if samples.shape[0] == 0:
            return _not_measured("no_audio")
        if samples.shape[0] / float(rate) > max_sec:
            return _not_measured("too_long")
        voice, music = separator(samples, int(rate))
        return summarise_stems(np.asarray(voice), np.asarray(music), int(rate))
    finally:
        if os.path.exists(wav_path):
            os.unlink(wav_path)
