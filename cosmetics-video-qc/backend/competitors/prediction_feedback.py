"""On-demand prediction feedback, run at the end of a check (RUN 2 / W6).

There is no always-on scheduler: ``scrapers/scheduler.py`` was never deployed.
Checkpoint evaluation and calibration therefore run here, after a check has been
marked complete, bounded by a wall-clock budget and never able to fail the check.

Cost note: ``evaluate_and_log_checkpoints`` refetches post metrics through the
single-post scraper, which spends provider credit. That is why this is bound to an
explicit on-demand path and not to a loop, and why the budget defaults to a small
number of seconds.
"""

from __future__ import annotations

import logging
import os
import time
from typing import Any, Callable

logger = logging.getLogger("competitors.prediction_feedback")

DEFAULT_BUDGET_SEC = 20.0
_TRUTHY = frozenset({"1", "true", "yes", "on"})


def _checkpoint_worker_enabled() -> bool:
    return (os.getenv("PREDICTION_CHECKPOINT_WORKER_ENABLED") or "").strip().lower() in _TRUTHY


def _budget_sec() -> float:
    raw = (os.getenv("ON_DEMAND_FEEDBACK_BUDGET_SEC") or "").strip()
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return DEFAULT_BUDGET_SEC
    return value if value > 0 else DEFAULT_BUDGET_SEC


def run_prediction_feedback(
    db: Any = None,
    *,
    budget_sec: float | None = None,
    clock: Callable[[], float] = time.monotonic,
    evaluate: Callable[..., Any] | None = None,
    recompute: Callable[..., Any] | None = None,
) -> dict[str, Any]:
    """Evaluate due checkpoints then recompute calibration, inside a time budget.

    Returns ``{"ran": bool, "checkpoints": int, "calibration": int, "seconds": float,
    "error": str | None}`` and NEVER raises. The caller (the check path) uses the
    return value for logging only.
    """
    started = clock()
    limit = budget_sec if budget_sec is not None else _budget_sec()
    result: dict[str, Any] = {
        "ran": False,
        "checkpoints": 0,
        "calibration": 0,
        "seconds": 0.0,
        "error": None,
    }

    if _checkpoint_worker_enabled():
        logger.debug("Skipping legacy on-demand prediction feedback because PREDICTION_CHECKPOINT_WORKER_ENABLED is on")
        return result

    try:
        if evaluate is None:
            from prediction.feedback import evaluate_and_log_checkpoints as evaluate
        if recompute is None:
            from prediction.calibration import PredictionCalibrator

            recompute = PredictionCalibrator.recompute_all_calibrations
    except Exception as exc:  # import failure: not this check's problem
        result["error"] = f"{type(exc).__name__}: {exc}"
        logger.warning("Prediction feedback unavailable: %s", result["error"])
        return result

    result["ran"] = True
    try:
        logged = evaluate(db) if db is not None else evaluate()
        result["checkpoints"] = len(logged or [])
    except Exception as exc:
        result["error"] = f"checkpoints: {type(exc).__name__}: {exc}"
        logger.warning("On-demand checkpoint evaluation failed: %s", result["error"])

    elapsed = clock() - started
    if elapsed >= limit:
        result["seconds"] = round(elapsed, 3)
        result["error"] = result["error"] or "budget exhausted after checkpoints"
        logger.info("Prediction feedback stopped at the %.1fs budget", limit)
        return result

    try:
        count = recompute(db) if db is not None else recompute()
        result["calibration"] = int(count or 0)
    except Exception as exc:
        result["error"] = result["error"] or f"calibration: {type(exc).__name__}: {exc}"
        logger.warning("On-demand calibration recompute failed: %s", result["error"])

    result["seconds"] = round(clock() - started, 3)
    return result
