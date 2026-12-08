from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta

from prediction.checkpoint_policy import (
    MAX_ATTEMPTS,
    is_supported_platform,
    parse_utc,
    retry_delay_seconds,
)

TERMINAL_STATUSES: frozenset[str] = frozenset(
    {"succeeded", "failed", "missed", "cancelled", "unsupported"}
)
ACTIVE_STATUSES: frozenset[str] = frozenset({"pending", "retry", "running"})


@dataclass(frozen=True)
class ClaimDecision:
    claimable: bool
    catch_up: bool = False


@dataclass(frozen=True)
class StateTransition:
    status: str
    actual_status: str | None = None
    next_attempt_at: datetime | None = None
    error_code: str | None = None
    reclaimed: bool = False


def initial_job_status(platform: str | None) -> str:
    return "pending" if is_supported_platform(platform) else "unsupported"


def can_claim_job(
    *,
    status: str,
    attempts: int,
    due_at: datetime | str,
    grace_ends_at: datetime | str,
    late_ends_at: datetime | str,
    next_attempt_at: datetime | str | None,
    now: datetime | str,
) -> ClaimDecision:
    if status not in ("pending", "retry"):
        return ClaimDecision(claimable=False)

    now_dt = parse_utc(now)
    due_dt = parse_utc(due_at)
    grace_dt = parse_utc(grace_ends_at)
    late_dt = parse_utc(late_ends_at)
    next_dt = parse_utc(next_attempt_at) if next_attempt_at is not None else None

    if now_dt < due_dt:
        return ClaimDecision(claimable=False)
    if next_dt is not None and now_dt < next_dt:
        return ClaimDecision(claimable=False)

    if now_dt <= grace_dt:
        if attempts < MAX_ATTEMPTS:
            return ClaimDecision(claimable=True, catch_up=False)
        return ClaimDecision(claimable=False)

    if status == "pending" and attempts == 0 and now_dt < late_dt:
        return ClaimDecision(claimable=True, catch_up=True)

    return ClaimDecision(claimable=False)


def classify_observation(
    *,
    due_at: datetime | str,
    grace_ends_at: datetime | str,
    late_ends_at: datetime | str,
    observed_at: datetime | str,
) -> str:
    obs_dt = parse_utc(observed_at)
    due_dt = parse_utc(due_at)
    grace_dt = parse_utc(grace_ends_at)
    late_dt = parse_utc(late_ends_at)

    if obs_dt < due_dt:
        return "before_due"
    if obs_dt <= grace_dt:
        return "on_time"
    if obs_dt < late_dt:
        return "late"
    return "after_window"


def transition_on_success(
    *,
    due_at: datetime | str,
    grace_ends_at: datetime | str,
    late_ends_at: datetime | str,
    observed_at: datetime | str,
) -> StateTransition:
    classification = classify_observation(
        due_at=due_at,
        grace_ends_at=grace_ends_at,
        late_ends_at=late_ends_at,
        observed_at=observed_at,
    )
    if classification == "on_time":
        return StateTransition(status="succeeded", actual_status="on_time")
    if classification == "late":
        return StateTransition(status="succeeded", actual_status="late")
    if classification == "before_due":
        return StateTransition(status="failed", error_code="observed_before_due")
    return StateTransition(status="failed", error_code="observed_after_window")


def transition_on_failure(
    *,
    attempts: int,
    catch_up: bool,
    retryable: bool,
    grace_ends_at: datetime | str,
    now: datetime | str,
    error_code: str | None = None,
) -> StateTransition:
    if catch_up:
        return StateTransition(status="failed", error_code=error_code or "catch_up_failed")
    if not retryable:
        return StateTransition(status="failed", error_code=error_code or "non_retryable")

    delay = retry_delay_seconds(attempts)
    if delay is None:
        return StateTransition(status="failed", error_code=error_code or "max_attempts_exhausted")

    now_dt = parse_utc(now)
    grace_dt = parse_utc(grace_ends_at)
    next_try = now_dt + timedelta(seconds=delay)
    if next_try <= grace_dt:
        return StateTransition(status="retry", next_attempt_at=next_try, error_code=error_code)
    return StateTransition(status="failed", error_code=error_code or "retry_window_expired")


def transition_on_expired_lease(
    *,
    attempts: int,
    catch_up: bool,
    grace_ends_at: datetime | str,
    now: datetime | str,
) -> StateTransition:
    now_dt = parse_utc(now)
    grace_dt = parse_utc(grace_ends_at)
    if not catch_up and attempts < MAX_ATTEMPTS and now_dt <= grace_dt:
        return StateTransition(status="running", reclaimed=True)
    return StateTransition(status="failed", error_code="lease_expired")


def transition_on_sweep(
    *,
    status: str,
    attempts: int,
    catch_up: bool,
    grace_ends_at: datetime | str,
    late_ends_at: datetime | str,
    locked_until: datetime | str | None,
    now: datetime | str,
) -> StateTransition | None:
    now_dt = parse_utc(now)
    grace_dt = parse_utc(grace_ends_at)
    late_dt = parse_utc(late_ends_at)

    if status == "pending" and attempts == 0 and now_dt >= late_dt:
        return StateTransition(status="missed", error_code="missed_window")
    if status == "retry" and now_dt > grace_dt:
        return StateTransition(status="failed", error_code="retry_window_expired")
    if status == "running" and locked_until is not None and now_dt >= parse_utc(locked_until):
        return transition_on_expired_lease(
            attempts=attempts,
            catch_up=catch_up,
            grace_ends_at=grace_dt,
            now=now_dt,
        )
    return None


def transition_on_unlink(status: str) -> StateTransition | None:
    if status in TERMINAL_STATUSES:
        return None
    return StateTransition(status="cancelled", error_code="unlinked")
