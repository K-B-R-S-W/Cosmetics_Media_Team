"""Process-level hard deadline. systemd restarts the worker after SIGKILL."""
from __future__ import annotations

import os
import signal
import threading


class HardDeadline:
    def __init__(self, seconds: int):
        self.seconds = seconds
        self._timer: threading.Timer | None = None

    def __enter__(self):
        self._timer = threading.Timer(self.seconds, lambda: os.kill(os.getpid(), signal.SIGKILL))
        self._timer.daemon = True
        self._timer.start()
        return self

    def __exit__(self, exc_type, exc, traceback):
        if self._timer:
            self._timer.cancel()
        return False
