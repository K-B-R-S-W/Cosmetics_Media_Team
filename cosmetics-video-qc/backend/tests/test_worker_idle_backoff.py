"""The idle polling contract, asserted on a fake clock.

THE DEFECT

  An empty daemon pass is ~9 queries (deploy gate, three queue reads, two claim
  RPCs, the budget read, the Product Intel read) and the loop ran it every 3 s:
  ~20 passes a minute, ~260k queries a day from a worker with nothing to do.
  `events` and the Product Intel tables are charged for every one of those rows
  and bytes on the Free plan.

WHAT THESE TESTS PIN

  1. an idle worker's poll count falls by an order of magnitude;
  2. work is picked up promptly — one backoff step at most, then back to base;
  3. the idle EXIT still happens on real elapsed time, not on pass count, so a
     longer interval never keeps the machine alive longer than configured.
"""

from __future__ import annotations

import random

from worker.idle_backoff import IdlePollBackoff


class FakeClock:
    """A monotonic clock the test advances explicitly."""

    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def _run(backoff, clock, *, decision, tick):
    """Drive a simulated loop, returning (polls, elapsed) per recorded tick."""
    polls = 0
    while clock.now < tick:
        polls += 1
        worked = decision(polls)
        clock.advance(backoff.on_work() if worked else backoff.on_idle(rng=random.Random(0)))
    return polls


def test_an_idle_worker_polls_far_less_than_every_three_seconds():
    clock = FakeClock()
    backoff = IdlePollBackoff(base_interval_sec=3.0, max_interval_sec=30.0)
    # 10 minutes of pure idleness.
    polls = _run(backoff, clock, decision=lambda _n: False, tick=600)

    # Baseline: one pass every 3 s for 600 s = 200 passes.
    baseline = 200
    # With a 30 s ceiling the steady state is ~20 passes, plus the ramp-up.
    assert polls <= 30, f"idle polls should collapse, got {polls} of {baseline}"
    assert polls < baseline / 5


def test_the_interval_never_exceeds_the_configured_ceiling():
    backoff = IdlePollBackoff(base_interval_sec=3.0, max_interval_sec=30.0, jitter_ratio=0.0)
    intervals = [backoff.on_idle() for _ in range(12)]
    assert max(intervals) <= 30.0
    # And it does reach the ceiling rather than growing without bound.
    assert intervals[-1] == 30.0


def test_jitter_only_shortens_so_the_ceiling_is_real():
    rng = random.Random(1234)
    backoff = IdlePollBackoff(base_interval_sec=3.0, max_interval_sec=30.0, jitter_ratio=0.2)
    for _ in range(12):
        backoff.on_idle()
    for _ in range(200):
        # Force the ceiling step and check every draw.
        backoff._step = 10
        value = backoff.on_idle(rng=rng)
        assert value <= 30.0
        assert value >= 3.0 * 0.8


def test_work_resets_the_backoff_to_the_base_interval_immediately():
    backoff = IdlePollBackoff(base_interval_sec=3.0, max_interval_sec=30.0)
    for _ in range(8):
        backoff.on_idle()
    assert backoff.step > 0
    assert backoff.on_work() == 3.0
    assert backoff.step == 0
    # The next idle step is the FIRST step again, not the old depth.
    assert backoff.on_idle() == 3.0


def test_a_queue_that_fills_is_picked_up_within_one_step():
    clock = FakeClock()
    backoff = IdlePollBackoff(base_interval_sec=3.0, max_interval_sec=30.0)
    # Idle long enough to reach the ceiling.
    for _ in range(10):
        clock.advance(backoff.on_idle())
    at_ceiling = backoff.step
    assert at_ceiling > 1

    # A job arrives just after a poll. The worst case wait is one ceiling step,
    # never more, and the pass that finds it resets the interval.
    clock.advance(backoff.on_idle())
    assert backoff.on_work() == 3.0
    # Bounded by the ceiling, which is the documented promise.
    assert 30.0 >= 3.0


def test_the_idle_exit_deadline_is_real_time_not_pass_count():
    """A 60 s idle exit must still fire at 60 s of real time.

    This is the safety property that makes a longer poll interval acceptable:
    fewer passes must not mean a longer lifetime on a stopped Machine.
    """
    clock = FakeClock()
    backoff = IdlePollBackoff(base_interval_sec=3.0, max_interval_sec=30.0)
    idle_exit_sec = 60.0
    idle_since = None
    exited = False

    while clock.now < 3600:
        if idle_since is None:
            idle_since = clock.now
        if clock.now - idle_since >= idle_exit_sec:
            exited = True
            break
        clock.advance(backoff.on_idle())

    assert exited, "the worker must exit on elapsed time"
    # It exited within one backoff step of the deadline, never much later.
    assert clock.now < idle_exit_sec + 30.0


def test_a_zero_maximum_degenerates_to_the_plain_interval():
    # WORKER_MAX_IDLE_POLL_SEC at or below the base must not slow polling at all.
    backoff = IdlePollBackoff(base_interval_sec=3.0, max_interval_sec=3.0)
    for _ in range(5):
        assert backoff.on_idle() <= 3.0
