"""Real progress for a running Trends scan, written best-effort.

The banner used to be one sentence because nothing recorded what the actor run was
doing. This module is the only place that writes ``trend_runs.progress_*``, and it
has three hard rules:

1. **Percent comes from real numbers only.** ``progress_percent`` is a pure function
   with unit tests; it never invents a number for a phase that has none, so the
   frontend can render an indeterminate bar instead of a fake percentage.
2. **A progress write can never fail or slow a scan.** Every exception is swallowed
   and logged at DEBUG. Nothing here raises into ``run_scan_job``.
3. **The migration may not be applied.** The first write that fails because the
   column is missing disables the writer for the rest of the run; the scan
   completes normally and the page shows an indeterminate bar.

The write itself is bounded: the item counter is refreshed at most once per
``PROGRESS_WRITE_INTERVAL_SEC``, and only when the value actually changed. A phase
change is always written (there are at most four per scan), so a transition is never
lost to the throttle.
"""

from __future__ import annotations

import logging
import time
from typing import Any, Callable

from trends.constants import (
    PROGRESS_COLLECTING_CEILING,
    PROGRESS_DONE_PERCENT,
    PROGRESS_SAVING_PERCENT,
    PROGRESS_SCORING_PERCENT,
    PROGRESS_WRITE_INTERVAL_SEC,
)

logger = logging.getLogger("trends.progress")

PHASE_STARTING = "starting"
PHASE_COLLECTING = "collecting"
PHASE_SCORING = "scoring"
PHASE_SAVING = "saving"
PHASE_DONE = "done"

#: Every phase the page's stepper knows, in order.
PHASES = (PHASE_STARTING, PHASE_COLLECTING, PHASE_SCORING, PHASE_SAVING, PHASE_DONE)


def progress_percent(
    phase: str | None,
    *,
    items: Any = None,
    expected: Any = None,
) -> int | None:
    """The bar's percentage for one phase, or None when it cannot be known.

    Two phases have a real numerator and denominator, so two bands MOVE:

      * ``collecting``: ``items / expected`` scaled onto 0..PROGRESS_COLLECTING_CEILING
        and capped, because a run may legitimately return fewer than the cap (and
        sometimes a couple more);
      * ``saving``: ``saved / total`` mapped across PROGRESS_SAVING_PERCENT..PROGRESS_DONE_PERCENT
        (90..100), so the bar keeps moving instead of freezing at 90 for the whole
        save. With no numbers it sits at the floor, which is still a true statement
        ("saving has started, nothing written yet").

    ``starting`` has spent nothing and counted nothing, so it returns None and the
    page shows an indeterminate bar labelled with the real state -- never a made-up 0%.

    The bands are constants (``trends.constants``) mirrored by
    ``frontend/src/lib/trends/constants.js``; a parity test pins the two.
    """
    if phase == PHASE_COLLECTING:
        try:
            have = int(items)
            want = int(expected)
        except (TypeError, ValueError):
            return None
        if want <= 0 or have < 0:
            return None
        scaled = round(have * PROGRESS_COLLECTING_CEILING / want)
        return max(0, min(PROGRESS_COLLECTING_CEILING, scaled))
    if phase == PHASE_SAVING:
        saved, total = _saving_pair(items, expected)
        if saved is None or total is None or total <= 0:
            return PROGRESS_SAVING_PERCENT
        span = PROGRESS_DONE_PERCENT - PROGRESS_SAVING_PERCENT
        mapped = PROGRESS_SAVING_PERCENT + round(saved * span / total)
        return max(PROGRESS_SAVING_PERCENT, min(PROGRESS_DONE_PERCENT, mapped))
    if phase == PHASE_SCORING:
        return PROGRESS_SCORING_PERCENT
    if phase == PHASE_DONE:
        return PROGRESS_DONE_PERCENT
    return None


def _saving_pair(items: Any, expected: Any) -> tuple[int | None, int | None]:
    """(saved, total) as non-negative ints, or (None, None) when either is unknown."""
    try:
        saved = int(items)
        total = int(expected)
    except (TypeError, ValueError):
        return None, None
    if saved < 0 or total < 0:
        return None, None
    return saved, total


def looks_like_missing_column(error: BaseException, column: str = "progress_phase") -> bool:
    """True for "this column does not exist" (migration 054 not applied yet).

    PostgREST answers ``PGRST204`` ("Could not find the 'progress_phase' column ... in
    the schema cache"); raw Postgres answers SQLSTATE ``42703``. Both name the column,
    which is what keeps a transient network error from disabling the writer.
    """
    text = str(error or "")
    if column not in text:
        return False
    lowered = text.lower()
    return any(
        marker in lowered
        for marker in (
            "does not exist",
            "pgrs204",
            "could not find the",
            "schema cache",
            "42703",
            "undefined column",
        )
    )


class ScanProgress:
    """Throttled, best-effort ``trend_runs.progress_*`` writer for ONE run.

    Construct it with the database handle and the run id; call ``update`` as the scan
    advances; call ``close`` once the run's final row has been written. ``update``
    never raises and never performs more than one write per
    ``PROGRESS_WRITE_INTERVAL_SEC`` for a repeating value.
    """

    def __init__(
        self,
        db: Any,
        run_id: str | None,
        *,
        expected: int | None = None,
        interval_sec: float = PROGRESS_WRITE_INTERVAL_SEC,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._db = db
        self._run_id = str(run_id) if run_id else None
        self._expected = int(expected) if expected is not None else None
        self._interval = max(0.0, float(interval_sec))
        self._clock = clock
        self._disabled = not bool(self._run_id)
        self._closed = False
        self._last_write_at: float | None = None
        self._last_written: tuple[str | None, int | None] = (None, None)
        if self._disabled:
            logger.debug("Scan progress disabled: no run id")

    # ------------------------------------------------------------------ state ---
    @property
    def disabled(self) -> bool:
        return self._disabled

    @property
    def expected(self) -> int | None:
        return self._expected

    def set_expected(self, expected: int | None) -> None:
        """The plan's cap, known only after ``build_plan``."""
        try:
            self._expected = int(expected) if expected is not None else None
        except (TypeError, ValueError):
            self._expected = None

    # ----------------------------------------------------------------- writes ---
    def update(
        self,
        phase: str,
        *,
        items: Any = None,
        expected: Any = None,
        force: bool = False,
    ) -> None:
        """Record one phase (and, while collecting or saving, the real item count).

        ``expected`` overrides the run's stored denominator for THIS write. Collecting
        counts against the plan's cap; saving counts against the number of reels
        actually being saved, which is a different (smaller) number, so the bar has to
        carry both.

        ``force`` is for the terminal write made inside the run's own final update,
        which must not be dropped by the throttle.
        """
        if self._disabled or self._closed:
            return
        try:
            clean_phase = str(phase or "").strip() or None
            if clean_phase not in PHASES:
                return
            count = _coerce_count(items)
            denominator = _coerce_count(expected) if expected is not None else self._expected
            phase_changed = clean_phase != self._last_written[0]
            # Nothing new: the same phase with the same count is not a write.
            if not force and not phase_changed and count == self._last_written[1]:
                return
            # Throttle ONLY the repeating counter. A phase change is rare and is what
            # makes the stepper honest, so it always goes through.
            if not force and not phase_changed and self._last_write_at is not None:
                if self._clock() - self._last_write_at < self._interval:
                    return
            if not self._write(clean_phase, count, denominator):
                return
            self._last_written = (clean_phase, count)
            self._last_write_at = self._clock()
        except Exception as exc:  # noqa: BLE001 - progress must never fail a scan
            logger.debug("Scan progress update skipped: %s", type(exc).__name__)

    def close(self) -> None:
        """No further writes: the run's final row has already been written."""
        self._closed = True

    def _write(self, phase: str, count: int | None, expected: int | None = None) -> bool:
        patch: dict[str, Any] = {
            "progress_phase": phase,
            "progress_expected": expected if expected is not None else self._expected,
            "progress_updated_at": _utc_now_iso(),
        }
        if count is not None:
            patch["progress_items"] = count
        try:
            self._db.table("trend_runs").update(patch).eq("id", self._run_id).execute()
            return True
        except Exception as exc:  # noqa: BLE001 - swallowed by design
            if looks_like_missing_column(exc):
                # Migration 054 is not applied on this database. Disable for THIS run
                # and let the scan finish; the page falls back to an indeterminate bar.
                self._disabled = True
                logger.debug(
                    "Scan progress disabled for run %s: progress columns are missing",
                    self._run_id,
                )
            else:
                logger.debug("Scan progress write failed: %s: %s", type(exc).__name__, exc)
            return False


def _coerce_count(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if number >= 0 else None


def _utc_now_iso() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat()


__all__ = [
    "PHASES",
    "PHASE_COLLECTING",
    "PHASE_DONE",
    "PHASE_SAVING",
    "PHASE_SCORING",
    "PHASE_STARTING",
    "ScanProgress",
    "looks_like_missing_column",
    "progress_percent",
]
