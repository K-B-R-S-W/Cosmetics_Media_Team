from __future__ import annotations

import io
import json
import logging
import urllib.error
from pathlib import Path
from unittest.mock import patch

import pytest

from music.providers.songfinder import (
    SONGFINDER_HOST,
    SONGFINDER_PATH,
    SONGFINDER_URL,
    SongFinderProvider,
)


class _FakeHTTPResponse:
    def __init__(self, payload: dict | str):
        if isinstance(payload, str):
            self._raw = payload.encode("utf-8")
        else:
            self._raw = json.dumps(payload).encode("utf-8")

    def read(self) -> bytes:
        return self._raw

    def __enter__(self) -> _FakeHTTPResponse:
        return self

    def __exit__(self, exc_type, exc, tb) -> bool:
        return False


@pytest.fixture()
def sample_wav(tmp_path: Path) -> str:
    wav_path = tmp_path / "sample.wav"
    wav_path.write_bytes(b"RIFF\x00\x00\x00\x00WAVEfmt ")
    return str(wav_path)


def test_songfinder_no_match_returns_none_without_error_log(sample_wav: str, caplog: pytest.LogCaptureFixture):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    reply = {"success": True, "noMatch": True, "message": "No match found"}

    with caplog.at_level(logging.INFO, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
            result = provider.identify_sample(sample_wav)

    assert result is None
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]
    assert any(r.levelno == logging.INFO for r in caplog.records)
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_success_false_returns_none_without_error_log(sample_wav: str, caplog: pytest.LogCaptureFixture):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    reply = {"success": False, "message": "Could not recognize"}

    with caplog.at_level(logging.INFO, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
            result = provider.identify_sample(sample_wav)

    assert result is None
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]
    assert any(r.levelno == logging.INFO for r in caplog.records)


def test_songfinder_parses_track_title_and_subtitle(sample_wav: str):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    reply = {
        "success": True,
        "track": {"title": "Velvet Glow", "subtitle": "Studio Rose"},
    }

    with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
        match = provider.identify_sample(sample_wav)

    assert match is not None
    assert match.title == "Velvet Glow"
    assert match.artist == "Studio Rose"
    assert match.confidence_score == 0.85
    assert match.raw_response == reply


def test_songfinder_parses_result_name_and_artists_list(sample_wav: str):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    reply = {
        "success": True,
        "result": {
            "name": "Luminous Nights",
            "artists": ["Aria", "Nova"],
        },
    }

    with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
        match = provider.identify_sample(sample_wav)

    assert match is not None
    assert match.title == "Luminous Nights"
    assert match.artist == "Aria, Nova"
    assert match.confidence_score == 0.85
    assert match.raw_response == reply


def test_songfinder_success_without_title_logs_warning_with_raw_json(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    reply = {"success": True, "payload": {"id": 42, "unmapped": "value"}}

    with caplog.at_level(logging.WARNING, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
            result = provider.identify_sample(sample_wav)

    assert result is None
    warning_records = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warning_records) == 1
    assert '"unmapped": "value"' in warning_records[0].getMessage()
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_http_403_returns_none_and_logs_status_and_body(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    err = urllib.error.HTTPError(
        url=SONGFINDER_URL,
        code=403,
        msg="Forbidden",
        hdrs={},
        fp=io.BytesIO(b'{"message":"You are not subscribed to this API."}'),
    )

    with caplog.at_level(logging.INFO, logger="music.songfinder"):
        with patch("urllib.request.urlopen", side_effect=err):
            result = provider.identify_sample(sample_wav)

    assert result is None
    error_records = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert len(error_records) == 1
    msg = error_records[0].getMessage()
    assert "403" in msg
    assert "You are not subscribed to this API." in msg
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_http_429_returns_none_and_logs_warning_only(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    err = urllib.error.HTTPError(
        url=SONGFINDER_URL,
        code=429,
        msg="Too Many Requests",
        hdrs={},
        fp=io.BytesIO(b'{"message":"Rate limit exceeded"}'),
    )

    with caplog.at_level(logging.INFO, logger="music.songfinder"):
        with patch("urllib.request.urlopen", side_effect=err):
            result = provider.identify_sample(sample_wav)

    assert result is None
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]
    warning_records = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warning_records) == 1
    msg = warning_records[0].getMessage()
    assert "429" in msg
    assert "Rate limit exceeded" in msg
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_request_url_headers_and_key_not_logged(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    secret_key = "super-secret-rapidapi-key-999"
    provider = SongFinderProvider(api_key=secret_key)
    captured: dict[str, object] = {}

    def fake_urlopen(req, timeout=None):
        captured["req"] = req
        captured["timeout"] = timeout
        return _FakeHTTPResponse({"success": True, "noMatch": True, "message": "No match found"})

    with caplog.at_level(logging.DEBUG, logger="music.songfinder"):
        with patch("urllib.request.urlopen", side_effect=fake_urlopen):
            provider.identify_sample(sample_wav)

    req = captured["req"]
    assert req.full_url == f"https://{SONGFINDER_HOST}{SONGFINDER_PATH}?startTime=0"
    assert req.get_method() == "POST"
    assert captured["timeout"] == 12

    headers_lower = {k.lower(): v for k, v in req.header_items()}
    assert headers_lower["x-rapidapi-host"] == "songfinder-file-recognition.p.rapidapi.com"
    assert headers_lower["x-rapidapi-key"] == secret_key
    assert b'name="file"' in req.data
    assert secret_key not in caplog.text
