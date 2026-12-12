"""EBU R128 loudness tests (P3.1 Part B).

The test signals are generated with ffmpeg, so the tests need the same
FFMPEG_PATH the worker uses (backend/.env).
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

from dotenv import load_dotenv

BACKEND = Path(__file__).resolve().parent.parent
load_dotenv(BACKEND / ".env")

from preprocessor.audio_loudness import (  # noqa: E402
    FFMPEG_BIN,
    analyze_loudness,
    measure_loudness,
)
from tests.media_tools_guard import require_binary  # noqa: E402


def _ffmpeg() -> str:
    return require_binary("FFMPEG_PATH", FFMPEG_BIN)


def _run_ffmpeg(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(
        [_ffmpeg(), "-hide_banner", "-y", *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )


def _ebur128_integrated(path: Path) -> float:
    """Independent measurement with ffmpeg's ebur128 filter (reference value)."""
    proc = subprocess.run(
        [
            _ffmpeg(), "-hide_banner", "-nostats",
            "-i", str(path),
            "-filter_complex", "ebur128=peak=true",
            "-f", "null", "-",
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    matches = re.findall(r"I:\s+(-?[0-9.]+) LUFS", proc.stderr or "")
    assert matches, "ebur128 produced no integrated loudness summary"
    return float(matches[-1])


def test_pink_noise_lufs_within_1_lu_of_ebur128(tmp_path: Path):
    wav = tmp_path / "pink_noise.wav"
    proc = _run_ffmpeg(["-f", "lavfi", "-i", "anoisesrc=d=10:c=pink:r=48000:a=0.1", str(wav)])
    assert proc.returncode == 0, proc.stderr

    measured = measure_loudness(str(wav))
    assert measured["lufs_measured"] is True
    assert measured["lufs_integrated"] is not None
    assert measured["true_peak_dbtp"] is not None
    assert measured["lra"] is not None

    reference = _ebur128_integrated(wav)
    assert abs(measured["lufs_integrated"] - reference) <= 1.0


def test_sine_at_known_level_matches_theory(tmp_path: Path):
    # 1 kHz sine, amplitude 0.1 -> RMS -23.01 dBFS; K-weighting is 0 dB at 1 kHz,
    # so EBU R128 integrated loudness must be about -23 LUFS.
    wav = tmp_path / "sine.wav"
    proc = _run_ffmpeg([
        "-f", "lavfi",
        "-i", "aevalsrc=0.1*sin(2*PI*1000*t):s=48000:d=10",
        str(wav),
    ])
    assert proc.returncode == 0, proc.stderr

    measured = measure_loudness(str(wav))
    assert measured["lufs_measured"] is True
    assert abs(measured["lufs_integrated"] - (-23.0)) <= 1.0
    assert abs(measured["true_peak_dbtp"] - (-20.0)) <= 1.0


def test_silence_is_not_measured_with_a_reason(tmp_path: Path):
    wav = tmp_path / "silence.wav"
    proc = _run_ffmpeg(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", "3", str(wav)])
    assert proc.returncode == 0, proc.stderr

    measured = measure_loudness(str(wav))
    assert measured["lufs_measured"] is False
    assert measured["lufs_integrated"] is None
    assert measured["lufs_reason"] == "silence_or_no_audio"


def test_missing_file_is_not_measured(tmp_path: Path):
    measured = measure_loudness(str(tmp_path / "does_not_exist.wav"))
    assert measured["lufs_measured"] is False
    assert measured["lufs_integrated"] is None
    assert measured["lufs_reason"] == "file_not_found"


def test_analyze_loudness_returns_lufs_and_no_voice_music_estimate(tmp_path: Path):
    wav = tmp_path / "pink_noise.wav"
    proc = _run_ffmpeg(["-f", "lavfi", "-i", "anoisesrc=d=5:c=pink:r=22050:a=0.1", str(wav)])
    assert proc.returncode == 0, proc.stderr

    result = analyze_loudness(str(wav))
    assert result["lufs_measured"] is True
    assert isinstance(result["lufs_integrated"], float)
    assert isinstance(result["lra"], float)
    assert isinstance(result["true_peak_dbtp"], float)
    # The HPSS voice-vs-music estimate was retired (it could not match the owner's labels);
    # voice vs music now comes from preprocessor.voice_music.
    for retired in ("voice_rms_dbfs", "music_rms_dbfs", "voice_music_ratio_ok"):
        assert retired not in result
