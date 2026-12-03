"""The Trends budgets are one derived set, pinned so storage cannot drift.

frontend/src/lib/trends/constants.js mirrors these exact numbers and
frontend/tests/trendsConstants.test.mjs reads this file, so a change on either
side without the other fails a test.
"""

from __future__ import annotations

from trends import constants, repository


def test_the_scan_budgets_are_the_documented_numbers():
    assert constants.SCAN_HARD_TIMEOUT_SEC == 240
    assert constants.TRENDS_RUN_DEADLINE_SEC == 150
    assert constants.TRENDS_DATASET_DEADLINE_SEC == 20
    assert constants.SAVING_BUDGET_SEC == 210
    assert constants.SCAN_POST_COLLECT_MARGIN_SEC == 30


def test_the_budgets_derive_from_one_hard_ceiling():
    # Saving ends at 210 s from scan start; the hard deadline is 240 s.
    assert (
        constants.SAVING_BUDGET_SEC + constants.SCAN_POST_COLLECT_MARGIN_SEC
        == constants.SCAN_HARD_TIMEOUT_SEC
    )
    # Collection (150) + the dataset read (20) still leaves 40 s of the saving
    # budget when collection runs to its own limit.
    assert (
        constants.TRENDS_RUN_DEADLINE_SEC + constants.TRENDS_DATASET_DEADLINE_SEC
        < constants.SAVING_BUDGET_SEC
    )
    assert constants.TRENDS_RUN_DEADLINE_SEC < constants.SAVING_BUDGET_SEC
    assert constants.SAVING_BUDGET_SEC < constants.SCAN_HARD_TIMEOUT_SEC


def test_the_orphan_threshold_follows_the_hard_timeout():
    assert repository.RUNNING_SCAN_DEAD_AFTER_SEC == 540
    assert repository.RUNNING_SCAN_DEAD_AFTER_SEC == (
        constants.SCAN_HARD_TIMEOUT_SEC + constants.STALE_RUNNING_SCAN_GRACE_SEC
    )
