import json
import wave
from unittest.mock import MagicMock, patch

import pytest

from agents.base import GeminiExhaustedError
from config.api_keys import GEMINI_KEY
from preprocessor import transcribe as tr


@pytest.fixture(autouse=True)
def _video_key(monkeypatch):
    """P4.1: the single GEMINI_API_KEY_VIDEO key, independent of the developer .env."""
    monkeypatch.setenv("GEMINI_API_KEY_VIDEO", "test-key")
    GEMINI_KEY.reload_key()
    yield
    GEMINI_KEY.reload_key()


def _wav(tmp_path, seconds: float = 3.0, rate: int = 16000):
    path = tmp_path / "audio.wav"
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(b"\x00\x00" * int(rate * seconds))
    return path


def _patched_client(response_text: str):
    client = MagicMock()
    response = MagicMock()
    response.text = response_text
    client.models.generate_content.return_value = response
    return client


def test_valid_json_returns_segments_with_speaker_and_confidence(tmp_path):
    audio = _wav(tmp_path, 4.0)
    payload = {
        "language": "mixed",
        "text": "හෙලෝ everyone, shop now",
        "segments": [
            {"start": 0.0, "end": 1.5, "text": "හෙලෝ everyone", "speaker": "S1", "confidence": "high"},
            {"start": 1.5, "end": 3.0, "text": "shop now", "speaker": "S2", "confidence": "medium"},
        ],
    }
    with patch("preprocessor.transcribe.genai.Client", return_value=_patched_client(json.dumps(payload))):
        result = tr.transcribe(str(audio))

    assert result["text"] == "හෙලෝ everyone, shop now"
    assert [s["speaker"] for s in result["segments"]] == ["S1", "S2"]
    assert [s["confidence"] for s in result["segments"]] == ["high", "medium"]
    assert result["language"] == "mixed"
    assert result["model"]
    assert result["warnings"] == []


def test_malformed_json_raises_and_never_fabricates_text(tmp_path):
    audio = _wav(tmp_path, 2.0)
    with patch("preprocessor.transcribe.genai.Client", return_value=_patched_client("not json at all")), \
            patch("preprocessor.transcribe.time.sleep"):
        with pytest.raises(GeminiExhaustedError) as excinfo:
            tr.transcribe(str(audio))

    assert "transcription" in str(excinfo.value).lower()


def test_empty_response_raises(tmp_path):
    audio = _wav(tmp_path, 2.0)
    with patch("preprocessor.transcribe.genai.Client", return_value=_patched_client("")), \
            patch("preprocessor.transcribe.time.sleep"):
        with pytest.raises(GeminiExhaustedError):
            tr.transcribe(str(audio))


def test_invalid_timestamps_become_none_with_warning(tmp_path):
    audio = _wav(tmp_path, 3.0)
    payload = {
        "language": "en",
        "text": "too long",
        "segments": [
            {"start": 0.0, "end": 99.0, "text": "beyond the audio", "speaker": "S1", "confidence": "low"},
        ],
    }
    with patch("preprocessor.transcribe.genai.Client", return_value=_patched_client(json.dumps(payload))):
        result = tr.transcribe(str(audio))

    assert result["warnings"] == ["timestamps_unreliable"]
    assert result["segments"][0]["start"] is None
    assert result["segments"][0]["end"] is None
    assert result["text"] == "too long"


def test_non_monotonic_timestamps_are_flagged(tmp_path):
    audio = _wav(tmp_path, 10.0)
    payload = {
        "text": "out of order",
        "segments": [
            {"start": 5.0, "end": 6.0, "text": "second", "speaker": "S1", "confidence": "high"},
            {"start": 1.0, "end": 2.0, "text": "first", "speaker": "S1", "confidence": "high"},
        ],
    }
    with patch("preprocessor.transcribe.genai.Client", return_value=_patched_client(json.dumps(payload))):
        result = tr.transcribe(str(audio))

    assert result["warnings"] == ["timestamps_unreliable"]


def test_long_audio_uses_the_files_api(tmp_path, monkeypatch):
    audio = _wav(tmp_path, 2.0)
    monkeypatch.setattr(tr, "INLINE_LIMIT_BYTES", 10)  # force the Files API path

    client = _patched_client(json.dumps({"text": "hi", "segments": [], "language": "en"}))
    client.files.upload.return_value = MagicMock(uri="https://files.example/abc", mime_type="audio/wav", name="files/abc")

    with patch("preprocessor.transcribe.genai.Client", return_value=client):
        result = tr.transcribe(str(audio))

    assert client.files.upload.called
    assert client.files.delete.called
    assert result["text"] == "hi"


def test_small_audio_is_sent_inline(tmp_path, monkeypatch):
    audio = _wav(tmp_path, 1.0)
    monkeypatch.setattr(tr, "INLINE_LIMIT_BYTES", 50 * 1024 * 1024)

    client = _patched_client(json.dumps({"text": "hi", "segments": [], "language": "en"}))
    with patch("preprocessor.transcribe.genai.Client", return_value=client):
        tr.transcribe(str(audio))

    assert not client.files.upload.called


def test_long_audio_upload_sends_an_open_file_not_a_path(tmp_path, monkeypatch):
    audio = _wav(tmp_path, 2.0)
    monkeypatch.setattr(tr, "INLINE_LIMIT_BYTES", 10)
    client = _patched_client(json.dumps({"text": "hi", "segments": [], "language": "en"}))
    client.files.upload.return_value = MagicMock(uri="https://files.example/abc", mime_type="audio/wav", name="files/abc")

    with patch("preprocessor.transcribe.genai.Client", return_value=client):
        tr.transcribe(str(audio))

    sent = client.files.upload.call_args.kwargs["file"]
    assert not isinstance(sent, (str, bytes)) and hasattr(sent, "read")
