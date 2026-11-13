"""Process-level hard deadline. systemd restarts the worker after SIGKILL."""
from __future__ import annotations

import logging
import os
import signal
import threading

logger = logging.getLogger("worker.hard_deadline")


class HardDeadline:
    def __init__(self, seconds: int, label: str | None = None):
        self.seconds = seconds
        self.label = label
        self._timer: threading.Timer | None = None

    def __enter__(self):
        self._timer = threading.Timer(self.seconds, self._fire)
        self._timer.daemon = True
        self._timer.start()
        return self

    def _flush_logs(self) -> None:
        for handler in logging.getLogger().handlers:
            try:
                handler.flush()
            except Exception:  # noqa: BLE001 - never let logging block the exit
                pass

    def _terminate(self) -> None:
        logger.critical(
            "Hard deadline exceeded after %ss%s (pid %s); terminating the worker process",
            self.seconds,
            f" for {self.label}" if self.label else "",
            os.getpid(),
        )
        self._flush_logs()
        if hasattr(signal, "SIGKILL"):
            os.kill(os.getpid(), signal.SIGKILL)
        else:
            # Windows has no SIGKILL; exit with the conventional 128 + 9 status.
            os._exit(137)

    def _fire(self) -> None:
        try:
            self._terminate()
        except BaseException:  # noqa: BLE001 - the deadline must always end the process
            logger.critical("Hard deadline callback failed; exiting the worker process", exc_info=True)
            self._flush_logs()
            os._exit(137)

    def __exit__(self, exc_type, exc, traceback):
        if self._timer:
            self._timer.cancel()
        return False
