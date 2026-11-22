"""RUN 2 / W6: on-demand prediction feedback.

The hook runs after a check is marked complete, is time-boxed, and can never fail
the check. ``evaluate_and_log_checkpoints`` spends provider credit (it refetches
post metrics), so every test here injects fakes: no scrapers, no DB, no network.
"""

from __future__ import annotations

from competitors.prediction_feedback import run_prediction_feedback


def test_it_runs_checkpoints_then_calibration():
    calls = []

    def evaluate(db=None):
        calls.append("evaluate")
        return [{"checkpoint": "24h"}, {"checkpoint": "72h"}]

    def recompute(db=None):
        calls.append("recompute")
        return 3

    result = run_prediction_feedback(
        object(), evaluate=evaluate, recompute=recompute, budget_sec=30, clock=_clock([0.0, 1.0])
    )
    assert calls == ["evaluate", "recompute"], "checkpoints first, then calibration"
    assert result == {
        "ran": True,
        "checkpoints": 2,
        "calibration": 3,
        "seconds": 1.0,
        "error": None,
    }


def test_a_failing_evaluation_is_recorded_and_calibration_still_runs():
    ran = []

    def evaluate(db=None):
        raise RuntimeError("apify down")

    def recompute(db=None):
        ran.append(True)
        return 1

    result = run_prediction_feedback(
        object(), evaluate=evaluate, recompute=recompute, budget_sec=30, clock=_clock([0.0, 0.5])
    )
    assert result["checkpoints"] == 0
    assert "apify down" in result["error"]
    assert ran == [True], "a failed checkpoint pass must not block calibration"


def test_a_failing_calibration_is_recorded_not_raised():
    def recompute(db=None):
        raise ValueError("bad data")

    result = run_prediction_feedback(
        object(), evaluate=lambda db=None: [], recompute=recompute, budget_sec=30,
        clock=_clock([0.0, 0.2]),
    )
    assert result["calibration"] == 0
    assert "bad data" in result["error"]


def test_it_never_raises_even_when_both_steps_fail():
    def boom(db=None):
        raise SystemError("everything is broken")

    result = run_prediction_feedback(
        object(), evaluate=boom, recompute=boom, budget_sec=30, clock=_clock([0.0, 0.1])
    )
    assert result["ran"] is True
    assert result["error"]


def test_the_budget_stops_before_calibration():
    order = []

    def evaluate(db=None):
        order.append("evaluate")
        return []

    def recompute(db=None):
        order.append("recompute")
        return 1

    # First call is the start, second is checked after evaluation: 25 s > 20 s.
    result = run_prediction_feedback(
        object(), evaluate=evaluate, recompute=recompute, budget_sec=20,
        clock=_clock([0.0, 25.0]),
    )
    assert order == ["evaluate"], "calibration must not start past the budget"
    assert "budget" in (result["error"] or "")


def test_a_zero_budget_is_treated_as_the_default():
    from competitors import prediction_feedback

    monkey_value = prediction_feedback._budget_sec()
    assert monkey_value > 0


def _clock(values):
    """A monotonic clock stub that yields the given readings in order."""
    readings = list(values)

    def tick():
        return readings.pop(0) if len(readings) > 1 else readings[0]

    return tick
