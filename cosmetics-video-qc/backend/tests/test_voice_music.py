"""Voice vs music from separated stems: pure-numpy summary, gating and failure paths.

No torch, no demucs, no network: the separator is injected, and audio is synthetic.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from preprocessor import voice_music as vm

SR = 44100


def _db_to_amp(db: float) -> float:
    return 10 ** (db / 20.0)


def _tone_bursts(seconds: float, db: float, on: float = 0.6, off: float = 0.2) -> np.ndarray:
    """A 'voice': 220 Hz bursts at `db` dBFS RMS, with short gaps."""
    t = np.arange(int(seconds * SR)) / SR
    wave = np.sin(2 * np.pi * 220 * t) * _db_to_amp(db) * np.sqrt(2)
    gate = ((t % (on + off)) < on).astype(float)
    return (wave * gate).astype(np.float32)


def _noise(seconds: float, db: float, seed: int = 0) -> np.ndarray:
    rng = np.random.default_rng(seed)
    x = rng.standard_normal(int(seconds * SR))
    return (x / x.std() * _db_to_amp(db)).astype(np.float32)


def test_voice_above_music_gap_matches_construction():
    voice = _tone_bursts(20, -20)
    music = _noise(20, -30)
    out = vm.summarise_stems(voice, music, SR)
    assert out["measured"] is True and out["voice_present"] is True
    # voice RMS over active frames is about -20 dBFS, music -30: 10 dB gap, within 1.5 dB.
    assert out["voice_minus_music_db"] == pytest.approx(10.0, abs=1.5)
    assert out["voice_dbfs"] == pytest.approx(-20.0, abs=1.5)
    assert out["music_dbfs"] == pytest.approx(-30.0, abs=1.5)
    assert out["music_within_6db_pct"] == pytest.approx(0.0, abs=1.0)


def test_music_close_to_voice_reports_competition():
    voice = _tone_bursts(20, -20)
    music = _noise(20, -23)  # 3 dB below the voice: always within 6 dB
    out = vm.summarise_stems(voice, music, SR)
    assert out["voice_minus_music_db"] == pytest.approx(3.0, abs=1.5)
    assert out["music_within_6db_pct"] > 95.0


def test_music_louder_than_voice_gives_negative_gap():
    out = vm.summarise_stems(_tone_bursts(20, -30), _noise(20, -20), SR)
    assert out["voice_minus_music_db"] < 0


def test_music_only_has_no_voice_and_no_levels():
    out = vm.summarise_stems(np.zeros(20 * SR, dtype=np.float32), _noise(20, -20), SR)
    assert out["measured"] is True
    assert out["voice_present"] is False
    assert out["voice_dbfs"] is None and out["voice_minus_music_db"] is None
    assert out["music_within_6db_pct"] is None


def test_a_brief_voice_blip_is_not_a_voice():
    voice = np.zeros(30 * SR, dtype=np.float32)
    voice[: 2 * SR] = _tone_bursts(2, -20, on=2.0, off=0.0)  # 2 s of 30 s: under 5 s and 10 %
    out = vm.summarise_stems(voice, _noise(30, -25), SR)
    assert out["voice_present"] is False and out["voice_minus_music_db"] is None


def test_empty_audio_is_not_measured():
    out = vm.summarise_stems(np.zeros(0, dtype=np.float32), np.zeros(0, dtype=np.float32), SR)
    assert out["measured"] is False and out["reason"] == "no_audio"


def test_disabled_by_default(monkeypatch, tmp_path: Path):
    monkeypatch.delenv("AUDIO_VOICE_MUSIC_SEPARATION", raising=False)
    out = vm.measure_voice_music(str(tmp_path / "missing.mp4"))
    assert out == {"measured": False, "reason": "disabled", "method": vm.METHOD}


def test_blank_setting_means_disabled(monkeypatch, tmp_path: Path):
    monkeypatch.setenv("AUDIO_VOICE_MUSIC_SEPARATION", "")
    assert vm.measure_voice_music(str(tmp_path / "x.mp4"))["reason"] == "disabled"


def test_enabled_but_demucs_missing_reports_not_installed(monkeypatch, tmp_path: Path):
    monkeypatch.setenv("AUDIO_VOICE_MUSIC_SEPARATION", "on")

    def boom():
        raise ImportError("no demucs")

    monkeypatch.setattr(vm, "_demucs_separator", boom)
    out = vm.measure_voice_music(str(tmp_path / "x.mp4"))
    assert out["measured"] is False and out["reason"] == "not_installed"


def test_model_load_failure_is_contained(monkeypatch, tmp_path: Path):
    monkeypatch.setenv("AUDIO_VOICE_MUSIC_SEPARATION", "on")

    def boom():
        raise RuntimeError("weights missing")

    monkeypatch.setattr(vm, "_demucs_separator", boom)
    out = vm.measure_voice_music(str(tmp_path / "x.mp4"))
    assert out["measured"] is False and out["reason"] == "model_unavailable"


def _write_wav(path: Path, stereo: np.ndarray) -> str:
    sf.write(str(path), stereo, SR)
    return str(path)


def test_end_to_end_with_injected_separator(tmp_path: Path):
    voice = _tone_bursts(12, -20)
    music = _noise(12, -32)
    mix = np.stack([voice + music, voice + music], axis=1)
    path = _write_wav(tmp_path / "mix.wav", mix)

    def fake_separator(samples, rate):
        assert samples.shape[1] == 2 and rate == SR
        return voice, music

    out = vm.measure_voice_music(path, separator=fake_separator)
    assert out["measured"] is True and out["voice_present"] is True
    assert out["voice_minus_music_db"] == pytest.approx(12.0, abs=2.0)


def test_too_long_is_skipped_not_run(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("AUDIO_VOICE_MUSIC_MAX_SEC", "5")
    path = _write_wav(tmp_path / "long.wav", np.zeros((8 * SR, 2), dtype=np.float32))

    def must_not_run(samples, rate):
        raise AssertionError("separator ran on an over-long file")

    out = vm.measure_voice_music(path, separator=must_not_run)
    assert out["measured"] is False and out["reason"] == "too_long"


def test_unreadable_file_is_no_audio(tmp_path: Path):
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"not a media file")
    out = vm.measure_voice_music(str(bad), separator=lambda s, r: (s[:, 0], s[:, 1]))
    assert out["measured"] is False and out["reason"] == "no_audio"


def test_quiet_stem_bleed_is_not_a_voice():
    # A voice stem that only carries faint bleed (about -50 dBFS, like an ASMR or music-only clip)
    # must not count as a voice even though it is "active" relative to its own loud level.
    out = vm.summarise_stems(_noise(30, -50, seed=3), _noise(30, -25, seed=4), SR)
    assert out["voice_present"] is False
    assert out["voice_minus_music_db"] is None
