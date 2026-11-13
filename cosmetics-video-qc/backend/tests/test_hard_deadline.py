import logging
import os
import signal
from unittest.mock import MagicMock, patch

from worker.hard_deadline import HardDeadline


def test_deadline_starts_daemon_timer_and_always_cancels_it():
    timer = MagicMock()
    with patch("worker.hard_deadline.threading.Timer", return_value=timer) as timer_factory:
        with HardDeadline(1800):
            pass

    timer_factory.assert_called_once()
    assert timer.daemon is True
    timer.start.assert_called_once_with()
    timer.cancel.assert_called_once_with()


def test_terminate_uses_sigkill_when_available(monkeypatch):
    kill = MagicMock()
    exit_now = MagicMock()
    monkeypatch.setattr(os, "kill", kill)
    monkeypatch.setattr(os, "_exit", exit_now)
    monkeypatch.setattr(signal, "SIGKILL", 9, raising=False)

    HardDeadline(1800, label="job abc")._terminate()

    kill.assert_called_once_with(os.getpid(), 9)
    exit_now.assert_not_called()


def test_terminate_falls_back_to_os_exit_without_sigkill(monkeypatch):
    kill = MagicMock()
    exit_now = MagicMock()
    monkeypatch.setattr(os, "kill", kill)
    monkeypatch.setattr(os, "_exit", exit_now)
    monkeypatch.delattr(signal, "SIGKILL", raising=False)

    HardDeadline(1800, label="job abc")._terminate()

    kill.assert_not_called()
    exit_now.assert_called_once_with(137)


def test_a_failing_callback_is_logged_and_still_exits(monkeypatch, caplog):
    exit_now = MagicMock()
    monkeypatch.setattr(os, "_exit", exit_now)
    deadline = HardDeadline(1800, label="job abc")

    def boom():
        raise AttributeError("SIGKILL missing")

    monkeypatch.setattr(deadline, "_terminate", boom)
    with caplog.at_level(logging.CRITICAL):
        deadline._fire()

    assert exit_now.call_args_list[-1].args == (137,)
    assert any("hard deadline" in record.message.lower() for record in caplog.records)
