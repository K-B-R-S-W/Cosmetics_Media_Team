from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from prediction.checkpoint_policy import compute_checkpoint_windows
from prediction.checkpoint_state import (
    ClaimDecision,
    can_claim_job,
    classify_observation,
    initial_job_status,
    transition_on_expired_lease,
    transition_on_failure,
    transition_on_success,
    transition_on_sweep,
    transition_on_unlink,
)

ANCHOR = datetime(2026, 12, 1, 0, 0, 0, tzinfo=timezone.utc)
WINDOWS = {w["checkpoint"]: w for w in compute_checkpoint_windows(ANCHOR)}


@pytest.mark.parametrize(
    ("platform", "expected"),
    [
        ("tiktok", "pending"),
        ("instagram", "pending"),
        ("instagram_reels", "pending"),
        ("facebook", "pending"),
        ("youtube", "pending"),
        ("snapchat", "unsupported"),
        ("unknown", "unsupported"),
        (None, "unsupported"),
    ],
)
def test_seed_initial_status(platform, expected):
    assert initial_job_status(platform) == expected


@pytest.mark.parametrize(
    ("status", "attempts", "now_offset_h", "next_offset_h", "expected"),
    [
        ("pending", 0, 23.99, None, ClaimDecision(False, False)),
        ("pending", 0, 24.0, None, ClaimDecision(True, False)),
        ("pending", 0, 30.0, None, ClaimDecision(True, False)),
        ("pending", 0, 30.01, None, ClaimDecision(True, True)),
        ("pending", 0, 71.99, None, ClaimDecision(True, True)),
        ("pending", 0, 72.0, None, ClaimDecision(False, False)),
        ("retry", 1, 25.0, 25.5, ClaimDecision(False, False)),
        ("retry", 1, 25.5, 25.5, ClaimDecision(True, False)),
        ("retry", 1, 30.01, 25.5, ClaimDecision(False, False)),
        ("retry", 5, 29.0, 28.0, ClaimDecision(False, False)),
        ("running", 1, 25.0, None, ClaimDecision(False, False)),
        ("succeeded", 1, 25.0, None, ClaimDecision(False, False)),
        ("unsupported", 0, 25.0, None, ClaimDecision(False, False)),
    ],
)
def test_claim_eligibility_table(status, attempts, now_offset_h, next_offset_h, expected):
    w = WINDOWS["24h"]
    now = ANCHOR + timedelta(hours=now_offset_h)
    next_at = ANCHOR + timedelta(hours=next_offset_h) if next_offset_h is not None else None
    decision = can_claim_job(
        status=status,
        attempts=attempts,
        due_at=w["due_at"],
        grace_ends_at=w["grace_ends_at"],
        late_ends_at=w["late_ends_at"],
        next_attempt_at=next_at,
        now=now,
    )
    assert decision == expected


@pytest.mark.parametrize(
    ("observed_offset", "expected_class", "expected_status", "expected_actual", "expected_err"),
    [
        (timedelta(hours=23, minutes=59), "before_due", "failed", None, "observed_before_due"),
        (timedelta(hours=24), "on_time", "succeeded", "on_time", None),
        (timedelta(hours=25), "on_time", "succeeded", "on_time", None),
        (timedelta(hours=30), "on_time", "succeeded", "on_time", None),
        (timedelta(hours=30, seconds=1), "late", "succeeded", "late", None),
        (timedelta(hours=30, minutes=1), "late", "succeeded", "late", None),
        (timedelta(hours=71, minutes=59, seconds=59), "late", "succeeded", "late", None),
        (timedelta(hours=72), "after_window", "failed", None, "observed_after_window"),
    ],
)
def test_observation_classification_and_success_transition(
    observed_offset, expected_class, expected_status, expected_actual, expected_err
):
    w = WINDOWS["24h"]
    obs = ANCHOR + observed_offset
    assert classify_observation(
        due_at=w["due_at"],
        grace_ends_at=w["grace_ends_at"],
        late_ends_at=w["late_ends_at"],
        observed_at=obs,
    ) == expected_class
    tr = transition_on_success(
        due_at=w["due_at"],
        grace_ends_at=w["grace_ends_at"],
        late_ends_at=w["late_ends_at"],
        observed_at=obs,
    )
    assert tr.status == expected_status
    assert tr.actual_status == expected_actual
    assert tr.error_code == expected_err


def test_retry_exhaustion_matches_24h_four_attempts_and_72h_five_attempts():
    w24 = WINDOWS["24h"]
    t = w24["due_at"]
    for attempt in range(1, 5):
        tr = transition_on_failure(
            attempts=attempt,
            catch_up=False,
            retryable=True,
            grace_ends_at=w24["grace_ends_at"],
            now=t,
            error_code="metric_unavailable",
        )
        if attempt < 4:
            assert tr.status == "retry"
            assert tr.next_attempt_at is not None
            t = tr.next_attempt_at
        else:
            assert tr.status == "failed"
            assert tr.next_attempt_at is None

    w72 = WINDOWS["72h"]
    t = w72["due_at"]
    for attempt in range(1, 6):
        tr = transition_on_failure(
            attempts=attempt,
            catch_up=False,
            retryable=True,
            grace_ends_at=w72["grace_ends_at"],
            now=t,
            error_code="metric_unavailable",
        )
        if attempt < 5:
            assert tr.status == "retry"
            assert tr.next_attempt_at is not None
            t = tr.next_attempt_at
        else:
            assert tr.status == "failed"
            assert tr.next_attempt_at is None


@pytest.mark.parametrize(
    ("attempts", "catch_up", "retryable", "expected_status"),
    [
        (1, False, False, "failed"),
        (1, True, True, "failed"),
        (1, True, False, "failed"),
        (5, False, True, "failed"),
    ],
)
def test_non_retryable_and_catch_up_failures_always_fail(attempts, catch_up, retryable, expected_status):
    w = WINDOWS["24h"]
    tr = transition_on_failure(
        attempts=attempts,
        catch_up=catch_up,
        retryable=retryable,
        grace_ends_at=w["grace_ends_at"],
        now=w["due_at"],
        error_code="provider_error",
    )
    assert tr.status == expected_status
    assert tr.next_attempt_at is None


@pytest.mark.parametrize(
    ("attempts", "catch_up", "now_offset_h", "expected_status", "expected_reclaimed", "expected_err"),
    [
        (1, False, 25.0, "running", True, None),
        (4, False, 30.0, "running", True, None),
        (5, False, 29.0, "failed", False, "lease_expired"),
        (1, False, 30.01, "failed", False, "lease_expired"),
        (1, True, 32.0, "failed", False, "lease_expired"),
    ],
)
def test_expired_lease_transitions(
    attempts, catch_up, now_offset_h, expected_status, expected_reclaimed, expected_err
):
    w = WINDOWS["24h"]
    tr = transition_on_expired_lease(
        attempts=attempts,
        catch_up=catch_up,
        grace_ends_at=w["grace_ends_at"],
        now=ANCHOR + timedelta(hours=now_offset_h),
    )
    assert tr.status == expected_status
    assert tr.reclaimed is expected_reclaimed
    assert tr.error_code == expected_err


def test_sweep_and_unlink_transitions():
    w = WINDOWS["24h"]
    missed = transition_on_sweep(
        status="pending",
        attempts=0,
        catch_up=False,
        grace_ends_at=w["grace_ends_at"],
        late_ends_at=w["late_ends_at"],
        locked_until=None,
        now=w["late_ends_at"],
    )
    assert missed is not None and missed.status == "missed"

    retry_expired = transition_on_sweep(
        status="retry",
        attempts=2,
        catch_up=False,
        grace_ends_at=w["grace_ends_at"],
        late_ends_at=w["late_ends_at"],
        locked_until=None,
        now=w["grace_ends_at"] + timedelta(seconds=1),
    )
    assert retry_expired is not None
    assert retry_expired.status == "failed"
    assert retry_expired.error_code == "retry_window_expired"

    for active in ("pending", "retry", "running"):
        tr = transition_on_unlink(active)
        assert tr is not None and tr.status == "cancelled"
    for terminal in ("succeeded", "failed", "missed", "cancelled", "unsupported"):
        assert transition_on_unlink(terminal) is None
