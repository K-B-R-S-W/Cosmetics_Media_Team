"""RUN 2 / W6: one canonical error_pct, shared by the backend and the UI.

The fixture is ``shared/error_pct_cases.json``; ``frontend/tests/errorPct.test.mjs``
reads the same file, so the two implementations cannot drift apart.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from prediction.error_pct import error_pct, error_pct_for_checkpoint, within_predicted_range

REPO_ROOT = Path(__file__).resolve().parents[2]
CASES = json.loads((REPO_ROOT / "shared" / "error_pct_cases.json").read_text(encoding="utf-8"))["cases"]


def test_the_fixture_is_the_shared_one():
    assert len(CASES) == 10
    assert (REPO_ROOT / "shared" / "error_pct_cases.json").exists()


@pytest.mark.parametrize("case", CASES, ids=lambda c: "a%sp%s" % (c["actual"], c["p50"]))
def test_error_pct_matches_the_shared_fixture(case):
    assert error_pct(case["actual"], case["p50"]) == case["error"]


@pytest.mark.parametrize("case", CASES, ids=lambda c: "a%sp%s" % (c["actual"], c["p50"]))
def test_within_range_matches_the_shared_fixture(case):
    assert within_predicted_range(case["actual"], case["p25"], case["p75"]) is case["within"]


def test_p50_wins_over_the_p25_p75_midpoint():
    # p50 = 1000, midpoint of 0..2000 = 1000: same answer here.
    # p50 = 500, midpoint of 0..2000 = 1000: the two disagree, p50 must win.
    assert error_pct_for_checkpoint(1500, 500, 0, 2000) == 200.0
    assert error_pct_for_checkpoint(1500, None, 0, 2000) == 50.0


def test_a_missing_p50_falls_back_to_the_midpoint():
    assert error_pct_for_checkpoint(1200, None, 800, 1400) == error_pct(1200, 1100)


def test_no_bounds_means_no_error():
    assert error_pct_for_checkpoint(1200, None, None, None) == 0.0


def test_non_numeric_and_zero_inputs_are_safe():
    assert error_pct("abc", 1000) == 0.0
    assert error_pct(1200, 0) == 0.0
    assert error_pct(1200, -5) == 0.0
    assert error_pct(None, None) == 0.0


def test_one_decimal_half_up():
    # 1/3 = 33.33..%, which must round to 33.3, never 33.2.
    assert error_pct(2, 3) == 33.3
    assert error_pct(100, 150) == 33.3


def test_the_feedback_record_uses_the_canonical_rule():
    from prediction.feedback import log_actual_performance

    record = log_actual_performance(
        "run-1", "24h", 1500, predicted_p25=0, predicted_p75=2000, predicted_p50=500
    )
    assert record["error_pct"] == 200.0, "the stored baseline must be p50, not the midpoint"

