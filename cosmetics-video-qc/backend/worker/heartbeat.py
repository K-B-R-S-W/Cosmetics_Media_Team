"""
worker/heartbeat.py — Background Heartbeat Thread for Worker Health
Master Spec v1 (§3, §7)
"""
from __future__ import annotations

import logging
import threading
from collections.abc import Callable

logger = logging.getLogger("worker.heartbeat")


class HeartbeatMonitor:
    """Spawns a daemon thread that invokes a heartbeat callback at regular intervals."""

    def __init__(self, heartbeat_fn: Callable[[], None], interval_sec: float = 15.0):
        self.heartbeat_fn = heartbeat_fn
        self.interval_sec = interval_sec
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._run, daemon=True, name="WorkerHeartbeat")
        self._thread.start()
        logger.info("Heartbeat thread started (interval=%.1fs)", self.interval_sec)

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread:
            self._thread.join(timeout=3.0)
        logger.info("Heartbeat thread stopped")

    def _run(self) -> None:
        while not self._stop_event.is_set():
            try:
                self.heartbeat_fn()
            except Exception as e:
                logger.warning("Heartbeat update failed: %s", e)
            self._stop_event.wait(self.interval_sec)
