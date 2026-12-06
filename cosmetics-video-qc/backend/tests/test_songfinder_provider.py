from __future__ import annotations

import io
import json
import logging
import socket
import urllib.error
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from music.providers.songfinder import (
    SONGFINDER_HOST,
    SONGFINDER_PATH,
    SONGFINDER_URL,
    SONGFINDER_USER_AGENT,
    SongFinderProvider,
)


class _FakeHTTPResponse:
    def __init__(self, payload: Any):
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


def test_songfinder_no_match_returns_none_without_error_log(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    reply = {"success": True, "noMatch": True, "message": "No match found"}

    with caplog.at_level(logging.INFO, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
            result = provider.identify_sample(sample_wav)

    assert result is None
    assert not [r for r in caplog.records if r.levelno >= logging.WARNING]
    assert any(r.levelno == logging.INFO for r in caplog.records)
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_success_false_returns_none_without_error_log(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    reply = {"success": False, "message": "Could not recognize"}

    with caplog.at_level(logging.INFO, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
            result = provider.identify_sample(sample_wav)

    assert result is None
    assert not [r for r in caplog.records if r.levelno >= logging.WARNING]
    assert any(r.levelno == logging.INFO for r in caplog.records)
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_parses_track_title_and_subtitle(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    reply = {
        "success": True,
        "track": {"title": "Velvet Glow", "subtitle": "Studio Rose"},
    }

    with caplog.at_level(logging.DEBUG, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
            match = provider.identify_sample(sample_wav)

    assert match is not None
    assert match.title == "Velvet Glow"
    assert match.artist == "Studio Rose"
    assert match.confidence_score == 0.85
    assert match.raw_response == reply
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_parses_result_name_and_artists_list(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    reply = {
        "success": True,
        "result": {
            "name": "Luminous Nights",
            "artists": ["Aria", "Nova"],
        },
    }

    with caplog.at_level(logging.DEBUG, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
            match = provider.identify_sample(sample_wav)

    assert match is not None
    assert match.title == "Luminous Nights"
    assert match.artist == "Aria, Nova"
    assert match.confidence_score == 0.85
    assert match.raw_response == reply
    assert "secret-rapidapi-key-123" not in caplog.text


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
    captured: dict[str, Any] = {}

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
    assert headers_lower["user-agent"] == SONGFINDER_USER_AGENT
    assert b'name="file"' in req.data
    assert secret_key not in caplog.text


def test_songfinder_parses_top_level_matches_list(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    reply = {"success": True, "matches": [{"title": "Silk Mirage", "artist": "Mina"}]}

    with caplog.at_level(logging.DEBUG, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
            match = provider.identify_sample(sample_wav)

    assert match is not None
    assert match.title == "Silk Mirage"
    assert match.artist == "Mina"
    assert match.confidence_score == 0.85
    assert match.raw_response == reply
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_parses_tracks_list_inside_data(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    reply = {
        "success": True,
        "data": {"tracks": [{"name": "Amber Mist", "author": "Sora"}]},
    }

    with caplog.at_level(logging.DEBUG, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
            match = provider.identify_sample(sample_wav)

    assert match is not None
    assert match.title == "Amber Mist"
    assert match.artist == "Sora"
    assert match.confidence_score == 0.85
    assert match.raw_response == reply
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_empty_list_logs_unrecognized_reply_warning(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    reply = {"success": True, "matches": []}

    with caplog.at_level(logging.WARNING, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
            result = provider.identify_sample(sample_wav)

    assert result is None
    warning_records = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warning_records) == 1
    assert "SongFinder returned an unrecognized reply" in warning_records[0].getMessage()
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_unknown_shape_without_success_key_logs_one_warning(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    reply = {"status": "ok", "metadata": {"code": 7}}

    with caplog.at_level(logging.WARNING, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
            result = provider.identify_sample(sample_wav)

    assert result is None
    warning_records = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warning_records) == 1
    msg = warning_records[0].getMessage()
    assert "SongFinder returned an unrecognized reply" in msg
    assert '"metadata": {"code": 7}' in msg
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_artists_list_of_dicts_joined(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    reply = {
        "track": {
            "title": "Petal Drift",
            "artists": [{"name": "X"}, {"name": "Y"}],
        }
    }

    with caplog.at_level(logging.DEBUG, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
            match = provider.identify_sample(sample_wav)

    assert match is not None
    assert match.title == "Petal Drift"
    assert match.artist == "X, Y"
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_top_level_title_and_artist_without_success_key(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    reply = {"title": "Golden Hour", "artist": "Luna"}

    with caplog.at_level(logging.DEBUG, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
            match = provider.identify_sample(sample_wav)

    assert match is not None
    assert match.title == "Golden Hour"
    assert match.artist == "Luna"
    assert match.confidence_score == 0.85
    assert match.raw_response == reply
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_invalid_json_returns_none_and_logs_one_error(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")

    with caplog.at_level(logging.INFO, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse("<html>oops</html>")):
            result = provider.identify_sample(sample_wav)

    assert result is None
    error_records = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert len(error_records) == 1
    assert "secret-rapidapi-key-123" not in caplog.text


@pytest.mark.parametrize("payload", [[1, 2, 3], '"just a string"'])
def test_songfinder_non_dict_json_returns_none_and_logs_warning(
    sample_wav: str, caplog: pytest.LogCaptureFixture, payload: Any
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")

    with caplog.at_level(logging.WARNING, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(payload)):
            result = provider.identify_sample(sample_wav)

    assert result is None
    warning_records = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warning_records) == 1
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_network_error_returns_none_and_logs_one_error(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")

    with caplog.at_level(logging.INFO, logger="music.songfinder"):
        with patch("urllib.request.urlopen", side_effect=urllib.error.URLError("dns lookup failed")):
            result = provider.identify_sample(sample_wav)

    assert result is None
    error_records = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert len(error_records) == 1
    assert "s:" in error_records[0].getMessage()
    assert "secret-rapidapi-key-123" not in caplog.text


@pytest.mark.parametrize(
    "exc",
    [
        socket.timeout("timed out"),
        TimeoutError("timed out"),
        urllib.error.URLError(socket.timeout("timed out")),
    ],
)
def test_songfinder_timeout_returns_none_and_logs_one_warning_only(
    sample_wav: str, caplog: pytest.LogCaptureFixture, exc: Exception
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    expected_bytes = Path(sample_wav).stat().st_size

    with caplog.at_level(logging.INFO, logger="music.songfinder"):
        with patch("urllib.request.urlopen", side_effect=exc):
            result = provider.identify_sample(sample_wav)

    assert result is None
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]
    warning_records = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warning_records) == 1
    msg = warning_records[0].getMessage()
    assert "SongFinder timed out after" in msg
    assert "limit 12s" in msg
    assert f"sample {expected_bytes} bytes" in msg
    assert any(f"{expected_bytes}-byte" in r.getMessage() for r in caplog.records if r.levelno == logging.INFO)
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_real_match_reply_parses_and_logs_size_and_elapsed(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    expected_bytes = Path(sample_wav).stat().st_size
    reply = {
        "success": True,
        "track": {
            "title": "Graceful",
            "artist": "Wesley Godown",
            "album": "Graceful - Single",
            "releaseDate": "2025",
            "genre": "Hip-Hop/Rap",
            "label": "9053528 Records DK",
            "coverArt": "https://example.com/cover.jpg",
            "isrc": "QT3F22580754",
        },
    }

    with caplog.at_level(logging.INFO, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
            match = provider.identify_sample(sample_wav)

    assert match is not None
    assert match.title == "Graceful"
    assert match.artist == "Wesley Godown"
    assert match.confidence_score == 0.85
    assert match.raw_response == reply
    info_messages = [r.getMessage() for r in caplog.records if r.levelno == logging.INFO]
    assert any(f"{expected_bytes}-byte" in m for m in info_messages)
    assert any("in " in m and m.endswith("s.") for m in info_messages)
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_http_500_returns_none_and_logs_one_error_with_status(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    err = urllib.error.HTTPError(
        url=SONGFINDER_URL,
        code=500,
        msg="Internal Server Error",
        hdrs={},
        fp=io.BytesIO(b"upstream crash"),
    )

    with caplog.at_level(logging.INFO, logger="music.songfinder"):
        with patch("urllib.request.urlopen", side_effect=err):
            result = provider.identify_sample(sample_wav)

    assert result is None
    error_records = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert len(error_records) == 1
    msg = error_records[0].getMessage()
    assert "500" in msg
    assert "upstream crash" in msg
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_unrecognized_reply_warning_truncated_to_500_chars(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    provider = SongFinderProvider(api_key="secret-rapidapi-key-123")
    reply = {"blob": "A" * 700, "tail_marker": "SHOULD_NOT_APPEAR"}
    raw_json = json.dumps(reply)
    assert len(raw_json) > 500

    with caplog.at_level(logging.WARNING, logger="music.songfinder"):
        with patch("urllib.request.urlopen", return_value=_FakeHTTPResponse(reply)):
            result = provider.identify_sample(sample_wav)

    assert result is None
    warning_records = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warning_records) == 1
    msg = warning_records[0].getMessage()
    prefix = "SongFinder returned an unrecognized reply: "
    assert msg.startswith(prefix)
    logged_body = msg[len(prefix) :]
    assert len(logged_body) == 500
    assert logged_body == raw_json[:500]
    assert "SHOULD_NOT_APPEAR" not in msg
    assert "secret-rapidapi-key-123" not in caplog.text


def test_songfinder_unconfigured_skips_urlopen(
    sample_wav: str, caplog: pytest.LogCaptureFixture
):
    with patch("music.providers.songfinder.resolve_provider_value", return_value=""):
        provider = SongFinderProvider()

    assert provider.is_configured() is False

    with caplog.at_level(logging.INFO, logger="music.songfinder"):
        with patch("urllib.request.urlopen") as mock_urlopen:
            result = provider.identify_sample(sample_wav)

    assert result is None
    mock_urlopen.assert_not_called()
    assert "secret-rapidapi-key-123" not in caplog.text
