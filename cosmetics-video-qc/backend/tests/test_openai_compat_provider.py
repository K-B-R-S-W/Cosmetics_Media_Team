"""V1 Part 3 — mocked tests for the temporary OpenAI-compatible provider."""

from __future__ import annotations

import wave
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from agents.base import GEMINI_KEY, call_gemini
from agents.openai_compat import (
    ProviderCapabilityError,
    chat_completion,
)
from config.api_keys import COMMANDCODE_KEY, MissingProviderKeyError
from config.llm_provider import commandcode_model
from preprocessor.transcribe import TranscriptionUnavailable, transcribe
from worker.orchestrator import AnalysisOrchestrator, JobContext


def _ctx(video_path: str = "video.mp4") -> JobContext:
    return JobContext(
        job_id="job-1",
        video_id="video-1",
        video_path=video_path,
        target_platforms=["tiktok"],
    )


def _wav(path: Path) -> Path:
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(8000)
        handle.writeframes(b"\x00\x00" * 800)
    return path


def test_commandcode_model_defaults_to_the_argon_test_model(monkeypatch):
    monkeypatch.delenv("COMMANDCODE_MODEL", raising=False)
    assert commandcode_model() == "google/gemini-4-argon"


def test_provider_unset_keeps_the_google_path(monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "gemini")
    response = MagicMock(text='{"ok": true}', usage_metadata=None)
    client = MagicMock()
    client.models.generate_content.return_value = response

    with patch.object(GEMINI_KEY, "get_key", return_value="fake-key"), \
         patch("agents.base._gemini_client", return_value=client) as gemini_client, \
         patch("agents.openai_compat.chat_completion", side_effect=AssertionError("adapter must not run")):
        assert call_gemini("hello") == {"ok": True}

    assert gemini_client.called
    assert client.models.generate_content.called


def test_openai_compat_uses_the_adapter_and_never_the_files_api(monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "openai_compat")
    with patch("agents.openai_compat.chat_completion", return_value='{"ok": true}') as adapter, \
         patch("agents.base._gemini_client", side_effect=AssertionError("Files API/Google client must not run")):
        assert call_gemini("hello", images=[]) == {"ok": True}
    adapter.assert_called_once()


def test_openai_compat_skips_the_files_api_and_sets_video_ref_none(monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "openai_compat")
    artifacts = {"warnings": []}

    with patch("worker.orchestrator.upload_video", side_effect=AssertionError("Files API must not run")):
        AnalysisOrchestrator()._prepare_video(_ctx(), artifacts)

    assert len(artifacts["warnings"]) == 1
    warning = artifacts["warnings"][0]
    assert warning["agent"] == "vision"
    assert warning["warning_type"] == "test_provider_keyframes_only"
    assert warning["message"] == "Test provider active: whole-video analysis skipped, keyframe fallback used."


def test_missing_key_error_names_commandcode_api_key(monkeypatch):
    monkeypatch.delenv("COMMANDCODE_API_KEY", raising=False)
    COMMANDCODE_KEY.reload_key()
    with patch("config.api_keys.resolve_provider_value", return_value=""):
        with pytest.raises(MissingProviderKeyError) as exc:
            chat_completion("hello")
    assert "COMMANDCODE_API_KEY" in str(exc.value)
    COMMANDCODE_KEY.reload_key()


def test_a_429_is_retried_then_succeeds(monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "openai_compat")
    COMMANDCODE_KEY.reload_key()
    retry = MagicMock(status_code=429, text="rate limited")
    ok = MagicMock(status_code=200)
    ok.json.return_value = {"choices": [{"message": {"content": '{"ok": true}'}}]}
    client = MagicMock()
    client.__enter__.return_value = client
    client.__exit__.return_value = False
    client.post.side_effect = [retry, ok]

    with patch.object(COMMANDCODE_KEY, "get_key", return_value="fake-key"), \
         patch("agents.openai_compat.httpx.Client", return_value=client), \
         patch("agents.openai_compat.time.sleep") as sleep:
        assert chat_completion("hello") == '{"ok": true}'

    assert client.post.call_count == 2
    assert sleep.call_count == 1


def test_audio_unsupported_skips_transcription_cleanly(tmp_path, monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "openai_compat")
    audio = _wav(tmp_path / "clip.wav")
    with patch("preprocessor.transcribe.is_openai_compat", return_value=True), \
         patch("agents.openai_compat.chat_completion",
               side_effect=ProviderCapabilityError(400, "audio input not supported")):
        with pytest.raises(TranscriptionUnavailable) as exc:
            transcribe(str(audio))
    assert "transcription skipped" in str(exc.value)


def test_the_speech_stage_records_the_audio_skip_warning(tmp_path, monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "openai_compat")
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"fake")
    (tmp_path / "clip_full_audio.wav").write_bytes(b"fake-audio")
    artifacts = {"warnings": []}

    with patch("worker.orchestrator.extract_full_audio"), \
         patch("worker.orchestrator.MusicOrchestrator") as music, \
         patch("preprocessor.transcribe.transcribe", side_effect=TranscriptionUnavailable("no audio")), \
         patch("worker.orchestrator.analyze_loudness", return_value={}):
        music.return_value.process_video_music.return_value = None
        result = AnalysisOrchestrator()._run_speech_and_music(_ctx(str(video)), artifacts)

    assert result["transcript"] == ""
    warning = artifacts["warnings"][0]
    assert warning["warning_type"] == "transcription_skipped_provider_unsupported"
    assert "transcription skipped" in warning["message"]
    assert "AI review finders" in warning["message"]
