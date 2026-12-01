"""Idle polling backoff for the shared worker.

WHY THIS EXISTS

  The daemon polls every ``WORKER_POLL_INTERVAL_SEC`` (3 s by default), and one
  idle pass is not one request. Measured on an idle pass, the loop reads:

    deploy gate (settings)           1
    analysis_jobs (other queues)     1
    scraper_runs                     1
    competitor_check_runs            1
    product_intel_scan_jobs claim    1  (an RPC)
    analysis_jobs claim              1  (an RPC)
    cost budget                      1  (a usage read)
    product_intel_scan_jobs (idle)   1

  about nine queries, and each is charged as egress. At 3 s that is ~20 passes a
  minute, roughly 180 queries a minute, ~260k a day, from a worker with nothing
  to do.

  This policy spaces the EMPTY passes out to ``max_interval_sec`` with jitter, so
  an idle worker costs a fraction of that. The two properties that make it safe:

    * it only ever applies to a pass that found NO work in any queue. A pass that
      did work resets to the base interval immediately, so a queue that fills
      while the worker is idle is still picked up within one backoff step;
    * the idle-exit deadline is measured from real time, not from the number of
      passes, so a longer interval never extends how long the worker stays alive.

  Both are asserted with a fake clock in ``tests/test_worker_idle_backoff.py``.
"""

from __future__ import annotations

import random
from dataclasses import dataclass


@dataclass
class IdlePollBackoff:
    """Exponential-ish backoff for empty poll passes, with jitter."""

    base_interval_sec: float
    max_interval_sec: float = 30.0
    factor: float = 2.0
    jitter_ratio: float = 0.2
    _step: int = 0

    def __post_init__(self) -> None:
        self.base_interval_sec = max(0.001, float(self.base_interval_sec))
        self.max_interval_sec = max(self.base_interval_sec, float(self.max_interval_sec))
        self.factor = max(1.0, float(self.factor))
        self.jitter_ratio = min(1.0, max(0.0, float(self.jitter_ratio)))

    @property
    def step(self) -> int:
        return self._step

    def _nominal(self) -> float:
        return min(
            self.max_interval_sec,
            self.base_interval_sec * (self.factor ** self._step),
        )

    def on_work(self) -> float:
        """A pass found work: reset and return the base interval."""
        self._step = 0
        return self.base_interval_sec

    def on_idle(self, *, rng: random.Random | None = None) -> float:
        """A pass found nothing: widen the interval and return it, with jitter."""
        interval = self._nominal()
        self._step += 1
        randomiser = rng or random
        if self.jitter_ratio <= 0:
            return interval
        # Jitter DOWN only, so the configured maximum is a real ceiling and a
        # queue that fills is never waited on for longer than max_interval_sec.
        return max(
            self.base_interval_sec,
            interval * (1.0 - randomiser.random() * self.jitter_ratio),
        )

    def reset(self) -> None:
        self._step = 0
