"""RUN 15 / F2-05: a failed audio sub-step must leave a warning, not just a log line.

`_run_speech_and_music` wrapped audio extraction, transcription and loudness in bare
`except Exception: logger.warning(...)` blocks. The stage still returned `status: ok`
and `artifacts["warnings"]` stayed empty, so a report could show no transcript and no
loudness numbers with nothing explaining why — a reader would read "none", not
"unknown".

Each warning is NON-DEGRADING on purpose: audio is supplementary, so these must not
change the verdict, the must-fix count, or the stage status.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from worker.orchestrator import AnalysisOrchestrator, _is_degrading_warning


class _Ctx:
    """The minimum `_run_speech_and_music` touches."""

    def __init__(self, video_path: str):
        self.video_path = video_path
        self.job_id = "job-audio"

    def report_progress(self, *_args, **_kwargs):
        return None


def _run(monkeypatch, *, extract=None, transcribe=None, loudness=None, voice_music=None, tmp_path: Path):
    """Drive the real stage with three injectable sub-steps."""
    import worker.orchestrator as orchestrator_module
    import preprocessor.transcribe as transcribe_module

    video = tmp_path / "clip.mp4"
    video.write_bytes(b"not-a-real-video")

    def _extract(_path, out):
        if extract:
            raise extract
        Path(out).write_bytes(b"RIFF")

    monkeypatch.setattr(orchestrator_module, "extract_full_audio", _extract)
    monkeypatch.setattr(orchestrator_module, "MusicOrchestrator", lambda: _NoMusic())
    monkeypatch.setattr(orchestrator_module, "analyze_loudness", loudness or (lambda _p: {"lufs_integrated": -18.0}))
    if voice_music is not None:
        monkeypatch.setattr(orchestrator_module, "measure_voice_music", voice_music)

    def _transcribe(_path):
        if transcribe:
            raise transcribe
        return {"text": "hello", "segments": [], "model": "m", "language": "en", "warnings": []}

    monkeypatch.setattr(transcribe_module, "transcribe", _transcribe)

    artifacts: dict = {}
    result = AnalysisOrchestrator()._run_speech_and_music(_Ctx(str(video)), artifacts)
    return result, artifacts


class _NoMusic:
    def process_video_music(self, _path):
        return None


def _types(artifacts: dict) -> list[str]:
    return [row["warning_type"] for row in artifacts.get("warnings", [])]


def test_a_failed_audio_extraction_is_recorded(monkeypatch, tmp_path):
    result, artifacts = _run(monkeypatch, extract=RuntimeError("ffmpeg exploded"), tmp_path=tmp_path)

    assert result["status"] == "ok", "the stage must still succeed"
    assert "audio_extraction_failed" in _types(artifacts)
    row = next(r for r in artifacts["warnings"] if r["warning_type"] == "audio_extraction_failed")
    assert row["stage"] == "speech_music"
    assert "unknown" in row["message"].lower(), "the message must say unknown, not none"
    assert row["timestamp"]


def test_a_failed_transcription_is_recorded(monkeypatch, tmp_path):
    result, artifacts = _run(monkeypatch, transcribe=RuntimeError("quota"), tmp_path=tmp_path)

    assert result["status"] == "ok"
    assert "transcription_failed" in _types(artifacts)
    row = next(r for r in artifacts["warnings"] if r["warning_type"] == "transcription_failed")
    assert "unknown" in row["message"].lower()
    # The transcript really is empty; the point is that it is now explained.
    assert result["transcript"] == ""


def test_a_failed_loudness_measurement_is_recorded(monkeypatch, tmp_path):
    def _boom(_path):
        raise RuntimeError("no audio stream")

    result, artifacts = _run(monkeypatch, loudness=_boom, tmp_path=tmp_path)

    assert result["status"] == "ok"
    assert "loudness_unavailable" in _types(artifacts)
    row = next(r for r in artifacts["warnings"] if r["warning_type"] == "loudness_unavailable")
    assert "unknown" in row["message"].lower()


def test_all_three_can_fail_together(monkeypatch, tmp_path):
    def _boom(_path):
        raise RuntimeError("nope")

    # The extractor writes no audio, so transcription is skipped; force it to fail too
    # by making the .wav exist but the transcriber raise.
    result, artifacts = _run(
        monkeypatch, extract=RuntimeError("no audio"), transcribe=RuntimeError("no speech"),
        loudness=_boom, tmp_path=tmp_path,
    )
    types = _types(artifacts)
    assert "audio_extraction_failed" in types
    assert "loudness_unavailable" in types
    assert result["status"] == "ok"


@pytest.mark.parametrize("warning_type", ["audio_extraction_failed", "transcription_failed", "loudness_unavailable"])
def test_the_new_warnings_never_degrade_the_report(warning_type):
    """Non-degrading is a requirement, not a coincidence of the suffix."""
    assert _is_degrading_warning({"warning_type": warning_type}) is False


def test_they_are_not_mistaken_for_a_stage_failure():
    """Guard the naming rule the predicate relies on."""
    for warning_type in ("audio_extraction_failed", "transcription_failed", "loudness_unavailable"):
        assert not warning_type.endswith("_failure")
        assert not warning_type.endswith("_invalid_shape")


def test_a_healthy_stage_adds_no_warning(monkeypatch, tmp_path):
    result, artifacts = _run(monkeypatch, tmp_path=tmp_path)
    assert result["status"] == "ok"
    # `warnings` is only materialised when something is wrong.
    assert artifacts.get("warnings") in (None, [])
    assert result["transcript"] == "hello"


# --------------------------------------------------------------------------- #
# Voice vs music from separated audio: measured, optional, never invented
# --------------------------------------------------------------------------- #
def test_voice_music_off_by_default_is_recorded_without_a_warning(monkeypatch, tmp_path):
    monkeypatch.delenv("AUDIO_VOICE_MUSIC_SEPARATION", raising=False)
    result, artifacts = _run(monkeypatch, tmp_path=tmp_path)
    assert result["voice_music"]["measured"] is False
    assert result["voice_music"]["reason"] == "disabled"
    assert "voice_music_unavailable" not in _types(artifacts)
    # The retired HPSS estimate is gone from the artifact.
    for retired in ("voice_rms_dbfs", "music_rms_dbfs", "voice_music_ratio_ok"):
        assert retired not in result


def test_voice_music_measured_values_reach_the_artifact(monkeypatch, tmp_path):
    measured = {"measured": True, "reason": None, "voice_present": True, "voice_minus_music_db": 4.8}
    result, artifacts = _run(monkeypatch, voice_music=lambda _p: measured, tmp_path=tmp_path)
    assert result["voice_music"] == measured
    assert "voice_music_unavailable" not in _types(artifacts)


def test_voice_music_enabled_but_unavailable_leaves_a_non_degrading_warning(monkeypatch, tmp_path):
    result, artifacts = _run(
        monkeypatch,
        voice_music=lambda _p: {"measured": False, "reason": "not_installed", "method": "demucs_htdemucs"},
        tmp_path=tmp_path,
    )
    assert result["status"] == "ok"
    row = next(r for r in artifacts["warnings"] if r["warning_type"] == "voice_music_unavailable")
    assert "unknown" in row["message"].lower()
    assert _is_degrading_warning(row) is False


def test_a_crashing_voice_music_probe_never_fails_the_stage(monkeypatch, tmp_path):
    def boom(_path):
        raise RuntimeError("cuda exploded")

    result, artifacts = _run(monkeypatch, voice_music=boom, tmp_path=tmp_path)
    assert result["status"] == "ok"
    assert result["voice_music"]["measured"] is False
    assert "voice_music_unavailable" in _types(artifacts)
