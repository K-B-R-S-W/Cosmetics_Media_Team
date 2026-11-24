"""RUN 12 / Step 4: the worker says so, once, when ffmpeg cannot run.

A broken ffmpeg on the worker host fails every media job, and until now the only
trace was a subprocess error deep inside a job. The startup check runs
`<binary> -version` for ffmpeg and ffprobe once, logs an ERROR naming the path and
the exit code, and changes nothing else: it never raises, never retries and calls
nothing on the network.
"""

from __future__ import annotations

import inspect
import logging

import pytest

from preprocessor import media_tools
from preprocessor.media_tools import check_binary, log_media_tools

FFMPEG = "C:/tools/ffmpeg.exe"
FFPROBE = "C:/tools/ffprobe.exe"


class _Completed:
    def __init__(self, returncode: int):
        self.returncode = returncode


@pytest.fixture(autouse=True)
def _configured_paths(monkeypatch):
    monkeypatch.setenv("FFMPEG_PATH", FFMPEG)
    monkeypatch.setenv("FFPROBE_PATH", FFPROBE)


def _errors(caplog):
    return [record for record in caplog.records if record.levelno >= logging.ERROR]


def test_a_working_pair_logs_no_error(monkeypatch, caplog):
    monkeypatch.setattr(media_tools.subprocess, "run", lambda *a, **k: _Completed(0))
    with caplog.at_level(logging.INFO):
        checks = log_media_tools()
    assert [check.ok for check in checks] == [True, True]
    assert _errors(caplog) == []


def test_a_non_zero_exit_logs_an_error_with_the_path_and_the_code(monkeypatch, caplog):
    def fake_run(command, **kwargs):
        return _Completed(3221225785 if command[0] == FFMPEG else 0)

    monkeypatch.setattr(media_tools.subprocess, "run", fake_run)
    with caplog.at_level(logging.INFO):
        checks = log_media_tools()
    assert checks[0].ok is False
    assert checks[1].ok is True
    errors = _errors(caplog)
    assert len(errors) == 1
    message = errors[0].getMessage()
    assert FFMPEG in message
    assert "3221225785" in message
    assert "0xC0000139" in message


def test_a_missing_binary_logs_an_error_and_does_not_raise(caplog):
    with caplog.at_level(logging.INFO):
        checks = log_media_tools()
    assert all(check.ok is False for check in checks)
    assert len(_errors(caplog)) == 2


def test_the_check_never_raises_even_when_subprocess_explodes(monkeypatch, caplog):
    def boom(*args, **kwargs):
        raise RuntimeError("the health check itself is broken")

    monkeypatch.setattr(media_tools.subprocess, "run", boom)
    with caplog.at_level(logging.INFO):
        assert log_media_tools() == []
    assert len(_errors(caplog)) == 1


def test_a_timeout_is_a_failure_not_a_crash(monkeypatch, caplog):
    def timeout(*args, **kwargs):
        raise media_tools.subprocess.TimeoutExpired(cmd="ffmpeg", timeout=1.0)

    monkeypatch.setattr(media_tools.subprocess, "run", timeout)
    with caplog.at_level(logging.INFO):
        checks = log_media_tools()
    assert [check.ok for check in checks] == [False, False]
    assert "timed out" in checks[0].detail


def test_a_windows_entrypoint_failure_is_shown_in_hex():
    check = check_binary("FFMPEG_PATH", "ffmpeg")
    assert check.name == "FFMPEG_PATH"
    assert "0x" in media_tools._describe_exit(0xC0000139)


def test_the_worker_runs_the_check_at_startup():
    from worker.runner import WorkerService

    source = inspect.getsource(WorkerService.run_daemon)
    assert "log_media_tools()" in source
    assert source.index("log_media_tools()") < source.index("get_db()")


def test_the_startup_check_spends_no_extra_work(monkeypatch):
    """One `-version` per binary, no shell, no retries, no network call."""
    calls = []

    def fake_run(command, **kwargs):
        calls.append((command, kwargs.get("shell")))
        return _Completed(0)

    monkeypatch.setattr(media_tools.subprocess, "run", fake_run)
    log_media_tools()
    assert calls == [([FFMPEG, "-version"], None), ([FFPROBE, "-version"], None)]
