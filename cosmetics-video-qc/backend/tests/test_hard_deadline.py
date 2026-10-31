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
