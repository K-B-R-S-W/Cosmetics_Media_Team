"""RUN 5c / Step 1: date-aware provider rates.

Two Gemini models have a documented promotional cutover. A flat rate table billed the
promo price for ever, so from the cutover date the ledger would understate spend by
half (gemini-4-argon) and the daily budget guard would allow about twice the real
spend.

Cutover is UTC midnight on the effective date: the promo pages list a date, not an
instant, and midnight UTC is the simplest boundary that never grants the discount to
a call made late on the day before it ends.
"""

from __future__ import annotations

from datetime import datetime, timezone

import pytest

from worker.cost_router import (
    PROVIDER_RATES,
    RATE_SCHEDULES,
    CostRouter,
    has_price,
    rate_for,
    scheduled_rate,
)

ARGON_CLIFF = datetime(2026, 12, 1, tzinfo=timezone.utc)
FLASH_CLIFF = datetime(2027, 1, 1, tzinfo=timezone.utc)


def _at(year: int, month: int, day: int, hour: int = 0) -> datetime:
    return datetime(year, month, day, hour, tzinfo=timezone.utc)


def _cost(model: str, at: datetime) -> float:
    return CostRouter(persist=False).calculate_cost(
        "gemini", model, input_tokens=1_000_000, output_tokens=1_000_000, at=at,
    )


# --------------------------------------------------------------------------- #
# gemini-4-argon: promo through 2026-11-30, then 4.00 / 20.00
# --------------------------------------------------------------------------- #
def test_argon_the_day_before_the_cliff_is_the_promo_rate():
    assert rate_for("gemini-4-argon", at=_at(2026, 11, 30)) == {
        "input_per_1m": 2.00, "output_per_1m": 10.00,
    }


def test_argon_the_last_minute_before_the_cliff_is_still_promo():
    assert rate_for("gemini-4-argon", at=_at(2026, 11, 30, 23)) == {
        "input_per_1m": 2.00, "output_per_1m": 10.00,
    }


def test_argon_on_the_cliff_day_is_the_list_rate():
    assert rate_for("gemini-4-argon", at=_at(2026, 12, 1)) == {
        "input_per_1m": 4.00, "output_per_1m": 20.00,
    }


def test_argon_the_day_after_the_cliff_is_the_list_rate():
    assert rate_for("gemini-4-argon", at=_at(2026, 12, 2)) == {
        "input_per_1m": 4.00, "output_per_1m": 20.00,
    }


def test_argon_cost_doubles_across_the_cliff():
    before = _cost("gemini-4-argon", _at(2026, 11, 30, 23))
    after = _cost("gemini-4-argon", _at(2026, 12, 1, 0))
    assert before == pytest.approx(12.00)   # 2 + 10
    assert after == pytest.approx(24.00)    # 4 + 20
    assert after == pytest.approx(before * 2)


# --------------------------------------------------------------------------- #
# gemini-3.8-flash: promo through 2026-12-31, then 1.50 / 7.50
# --------------------------------------------------------------------------- #
def test_flash_the_day_before_its_cliff_is_the_promo_rate():
    assert rate_for("gemini-3.8-flash", at=_at(2026, 12, 31, 23)) == {
        "input_per_1m": 0.75, "output_per_1m": 3.75,
    }


def test_flash_on_its_cliff_day_is_the_list_rate():
    assert rate_for("gemini-3.8-flash", at=_at(2027, 1, 1)) == {
        "input_per_1m": 1.50, "output_per_1m": 7.50,
    }


def test_flash_cost_doubles_across_its_cliff():
    before = _cost("gemini-3.8-flash", _at(2026, 12, 31, 23))
    after = _cost("gemini-3.8-flash", _at(2027, 1, 1))
    assert before == pytest.approx(4.50)
    assert after == pytest.approx(9.00)


# --------------------------------------------------------------------------- #
# models without a schedule are untouched
# --------------------------------------------------------------------------- #
def test_an_unscheduled_model_ignores_the_timestamp():
    for at in (_at(2025, 1, 1), _at(2026, 11, 22), _at(2030, 1, 1)):
        assert rate_for("gemini-3.1-pro-preview", at=at) == {
            "input_per_1m": 2.00, "output_per_1m": 12.00,
        }
        assert rate_for("gemini-3.7-flash", at=at) == {
            "input_per_1m": 0.10, "output_per_1m": 0.40,
        }


def test_an_unscheduled_model_is_not_in_the_schedules():
    assert "gemini-3.1-pro-preview" not in RATE_SCHEDULES
    assert "gemini-3.7-flash" not in RATE_SCHEDULES


def test_a_scheduled_model_is_not_also_in_the_flat_table():
    """Two sources would let one silently win; the schedule is the only source."""
    for model in RATE_SCHEDULES:
        assert model not in PROVIDER_RATES, f"{model} has both a flat rate and a schedule"


def test_an_unknown_model_still_has_no_price():
    assert has_price("no-such-model", provider="no-such-provider") is False


def test_the_provider_fallback_still_works():
    assert rate_for("unknown-model", provider="acrcloud") == {"per_query": 0.005}


# --------------------------------------------------------------------------- #
# has_price is unchanged
# --------------------------------------------------------------------------- #
def test_has_price_is_true_for_a_scheduled_model():
    assert has_price("gemini-4-argon") is True
    assert has_price("gemini-3.8-flash") is True


def test_has_price_is_true_for_an_unscheduled_model():
    assert has_price("gemini-3.1-pro-preview") is True
    assert has_price("gemini-embedding-001") is True


# --------------------------------------------------------------------------- #
# the budget guard uses the new rate
# --------------------------------------------------------------------------- #
def test_the_budget_guard_counts_the_post_cliff_price():
    """500k in + 500k out is $6 at the promo rate and $12 at the list rate.

    The guard reads the recorded spend, so crossing the cliff halves the number of
    analyses a given DAILY_BUDGET_USD allows.
    """
    router = CostRouter(persist=False)
    router.log_usage(
        job_id="j1", provider="gemini", model="gemini-4-argon",
        input_tokens=500_000, output_tokens=500_000, at=_at(2026, 12, 1),
    )
    status = router.budget_status()
    assert status.spent_usd == pytest.approx(12.00)
    # Blocked exactly when the recorded spend reaches the configured budget.
    assert status.blocked is (status.remaining_usd <= 0)
    assert status.remaining_usd == pytest.approx(status.budget_usd - 12.00)


def test_the_same_tokens_before_the_cliff_cost_half_as_much():
    router = CostRouter(persist=False)
    router.log_usage(
        job_id="j2", provider="gemini", model="gemini-4-argon",
        input_tokens=500_000, output_tokens=500_000, at=_at(2026, 11, 30),
    )
    status = router.budget_status()
    assert status.spent_usd == pytest.approx(6.00)


# --------------------------------------------------------------------------- #
# clock handling
# --------------------------------------------------------------------------- #
def test_a_naive_timestamp_is_treated_as_utc():
    naive = datetime(2026, 12, 1)
    aware = datetime(2026, 12, 1, tzinfo=timezone.utc)
    assert scheduled_rate("gemini-4-argon", naive) == scheduled_rate("gemini-4-argon", aware)


def test_a_timestamp_before_the_first_entry_uses_the_earliest_rate():
    assert scheduled_rate("gemini-4-argon", _at(2020, 1, 1)) == {
        "input_per_1m": 2.00, "output_per_1m": 10.00,
    }


def test_now_is_the_default():
    """rate_for() with no date means now; it must equal an explicit now."""
    now = datetime.now(timezone.utc)
    assert rate_for("gemini-4-argon") == rate_for("gemini-4-argon", at=now)
