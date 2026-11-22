"""The ONE error_pct definition, shared by Python and the frontend (RUN 2 / W6).

Before this, ``prediction/feedback.py`` used ``(p25 + p75) / 2`` as the baseline
and rounded to 2 decimals, while the frontend checkpoints route used the stored
``p50`` and rounded to 1 decimal. The same actual could therefore show two
different errors depending on which screen asked.

Canonical rule (owner decision):

    error_pct = |actual - p50| / p50 * 100

* ``p50`` is the stored predicted median. The midpoint of p25/p75 is used only as
  a fallback when no p50 exists, so old callers that never had one keep working.
* Rounded to 1 decimal, half away from zero, matching the UI's previous display.
* ``p50 <= 0`` yields ``0.0`` (the ratio is undefined, and a 0 prediction cannot
  have a meaningful percentage error).

The JavaScript twin is ``frontend/src/lib/errorPct.js`` and both are pinned by
``backend/tests/test_error_pct.py`` and ``frontend/tests/errorPct.test.mjs``
against the SAME fixture file (``shared/error_pct_cases.json``).
"""

from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal


def error_pct(actual: object, p50: object) -> float:
    """|actual - p50| / p50 * 100, one decimal, 0.0 when p50 <= 0."""
    actual_value = _number(actual)
    p50_value = _number(p50)
    if actual_value is None or p50_value is None or p50_value <= 0:
        return 0.0
    raw = abs(actual_value - p50_value) / p50_value * 100.0
    return float(Decimal(str(raw)).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))


def error_pct_for_checkpoint(actual: object, p50: object, p25: object = None, p75: object = None) -> float:
    """``error_pct`` with the documented p25/p75 fallback for a missing p50."""
    if _number(p50) is not None:
        return error_pct(actual, p50)
    p25_value = _number(p25)
    p75_value = _number(p75)
    if p25_value is None or p75_value is None:
        return 0.0
    return error_pct(actual, (p25_value + p75_value) / 2.0)


def within_predicted_range(actual: object, p25: object, p75: object) -> bool | None:
    """Whether the actual landed inside p25..p75; None when either bound is absent."""
    actual_value = _number(actual)
    p25_value = _number(p25)
    p75_value = _number(p75)
    if actual_value is None or p25_value is None or p75_value is None:
        return None
    return p25_value <= actual_value <= p75_value


def _number(value: object) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number == number and number not in (float("inf"), float("-inf")) else None
