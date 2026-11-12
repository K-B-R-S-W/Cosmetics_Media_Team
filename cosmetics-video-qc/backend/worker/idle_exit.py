"""Idle-exit policy for the analysis worker.

The policy is deliberately clock-agnostic: callers pass ``now`` from the same
monotonic clock they use for their loop, so tests can use a fake clock and the
production loop can use ``time.monotonic()``.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass
class IdleExitPolicy:
    idle_exit_sec: float
    idle_since: float | None = None

    @property
    def enabled(self) -> bool:
        return self.idle_exit_sec > 0

    def reset(self) -> None:
        self.idle_since = None

    def observe(self, now: float, *, queue_empty: bool, active_job: bool = False) -> bool:
        """Record one observation and return True when the grace period expired.

        A non-empty queue or an active job clears the idle window. The first empty
        observation only starts the window; the caller must re-check the queues
        before treating True as permission to exit.
        """
        if not self.enabled:
            return False
        if active_job or not queue_empty:
            self.idle_since = None
            return False
        if self.idle_since is None:
            self.idle_since = now
            return False
        return (now - self.idle_since) >= self.idle_exit_sec
