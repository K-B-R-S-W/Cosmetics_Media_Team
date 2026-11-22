"""
worker/cost_router.py — Central Cost Ledger & External Provider Call Router
Master Spec v1 (§4, §24, §25)
"""
from __future__ import annotations

import logging
import os
from dataclasses import dataclass, field
from datetime import datetime, timezone

logger = logging.getLogger("worker.cost_router")

# Standard Rates per 1M tokens or unit.
# Gemini prices come from the official pricing page (fetched 2026-11-02), with the
# promotional cutovers recorded so the ledger bills the right side of each cliff.
#
# A model with a known cutover uses a SCHEDULE in RATE_SCHEDULES instead of a flat
# entry. Cutover is at UTC midnight on the effective date (assumption: the promo
# pages list a date and not an instant, and UTC midnight is the simplest boundary
# that never gives an early discount to a late-in-the-day call).
PROVIDER_RATES = {
    "gemini-3.1-pro-preview": {"input_per_1m": 2.00, "output_per_1m": 12.00},
    "gemini-3.7-flash": {"input_per_1m": 0.10, "output_per_1m": 0.40},
    "gemini-embedding-001": {"input_per_1m": 0.15},
    "gemini-1.5-flash": {"input_per_1m": 0.075, "output_per_1m": 0.30},
    "acrcloud": {"per_query": 0.005},
    "songfinder": {"per_query": 0.002},
    "apify": {"per_compute_unit": 0.25},
}

# Date-aware rates. Each entry is a list of (effective_from_utc_date, rates); the
# LAST entry whose date is on or before the usage timestamp wins, so a call made at
# any time before the cliff is billed the promo rate and any call after it is billed
# the list rate.
#
#   gemini-4-argon   promo $2.00 / $10.00 through 2026-11-30, then $4.00 / $20.00
#                    (not available on the free tier)
#   gemini-3.8-flash promo $0.75 / $3.75  through 2026-12-31, then $1.50 / $7.50
#
# Our prompts are far below 200K tokens, so the higher tier is not modelled.
RATE_SCHEDULES = {
    "gemini-4-argon": [
        (datetime(2026, 1, 1, tzinfo=timezone.utc), {"input_per_1m": 2.00, "output_per_1m": 10.00}),
        (datetime(2026, 12, 1, tzinfo=timezone.utc), {"input_per_1m": 4.00, "output_per_1m": 20.00}),
    ],
    "gemini-3.8-flash": [
        (datetime(2026, 1, 1, tzinfo=timezone.utc), {"input_per_1m": 0.75, "output_per_1m": 3.75}),
        (datetime(2027, 1, 1, tzinfo=timezone.utc), {"input_per_1m": 1.50, "output_per_1m": 7.50}),
    ],
}


def _as_utc(at: datetime | None) -> datetime:
    """A naive timestamp is treated as UTC; None means "now"."""
    if at is None:
        return datetime.now(timezone.utc)
    if at.tzinfo is None:
        return at.replace(tzinfo=timezone.utc)
    return at.astimezone(timezone.utc)


def scheduled_rate(model: str, at: datetime | None = None) -> dict | None:
    """The rates in force at ``at`` for a scheduled model, else None."""
    schedule = RATE_SCHEDULES.get(model)
    if not schedule:
        return None
    moment = _as_utc(at)
    chosen = None
    for effective_from, rates in schedule:
        if moment >= effective_from:
            chosen = rates
        else:
            break
    # A call dated before the first entry still uses the earliest known rate.
    return chosen or schedule[0][1]


def rate_for(model: str, provider: str = "gemini", at: datetime | None = None) -> dict | None:
    """The rate table for a model (scheduled first), then the provider, else None."""
    return (
        scheduled_rate(model, at)
        or PROVIDER_RATES.get(model)
        or PROVIDER_RATES.get(provider)
    )


def has_price(model: str, provider: str = "gemini") -> bool:
    """False means the cost is unknown (never report an unknown price as $0.00)."""
    return bool(
        RATE_SCHEDULES.get(model)
        or PROVIDER_RATES.get(model)
        or PROVIDER_RATES.get(provider)
    )

DEFAULT_DAILY_BUDGET_USD = 5.0


@dataclass
class BudgetStatus:
    blocked: bool
    spent_usd: float
    budget_usd: float
    remaining_usd: float
    message: str | None = None



@dataclass
class UsageRecord:
    job_id: str | None
    provider: str
    model: str
    input_tokens: int = 0
    output_tokens: int = 0
    frames_processed: int = 0
    audio_sec: float = 0.0
    queries_count: int = 1
    estimated_cost_usd: float = 0.0
    timestamp: datetime = field(default_factory=lambda: datetime.now(timezone.utc))
    # P4.1: which caller spent the tokens (for example "ads_report"). NULL for the
    # video stages, which are identified by their job id.
    stage: str | None = None


class CostRouter:
    """Manages API usage tracking, ledger recording, and spending guardrails."""

    def __init__(self, daily_budget_usd: float = DEFAULT_DAILY_BUDGET_USD, persist: bool = True):
        self._default_budget = daily_budget_usd
        self.persist = persist
        self.records: list[UsageRecord] = []

    @property
    def daily_budget_usd(self) -> float:
        try:
            from agents.rules_lookup import load_rules
            rules = load_rules()
            cost_cfg = rules.get("cost") or rules.get("budget_guardrails") or {}
            cap = cost_cfg.get("dailySpendCap") or cost_cfg.get("daily_spend_cap")
            if cap is not None:
                return float(cap)
        except Exception:
            pass
        raw = os.getenv("DAILY_BUDGET_USD")
        if raw:
            try:
                return float(raw)
            except ValueError:
                pass
        return float(self._default_budget)

    @daily_budget_usd.setter
    def daily_budget_usd(self, val: float) -> None:
        self._default_budget = float(val)

    def calculate_cost(
        self,
        provider: str,
        model: str,
        input_tokens: int = 0,
        output_tokens: int = 0,
        audio_sec: float = 0.0,
        queries_count: int = 1,
        at: datetime | None = None,
    ) -> float:
        # ``at`` is the usage timestamp; None means now UTC. A scheduled model is
        # billed the rate in force at that instant, so a promo cliff cannot be
        # crossed by a long-running deployment.
        rate = rate_for(model, provider, at)
        if not rate:
            return 0.0

        cost = 0.0
        if "input_per_1m" in rate:
            cost += (input_tokens / 1_000_000.0) * rate["input_per_1m"]
        if "output_per_1m" in rate:
            cost += (output_tokens / 1_000_000.0) * rate["output_per_1m"]
        if "per_audio_minute" in rate:
            cost += (audio_sec / 60.0) * rate["per_audio_minute"]
        if "per_query" in rate:
            cost += queries_count * rate["per_query"]

        return round(cost, 6)

    def log_usage(
        self,
        job_id: str | None,
        provider: str,
        model: str,
        input_tokens: int = 0,
        output_tokens: int = 0,
        frames_processed: int = 0,
        audio_sec: float = 0.0,
        queries_count: int = 1,
        stage: str | None = None,
        cost_usd: float | None = None,
        at: datetime | None = None,
    ) -> UsageRecord:
        cost = self.calculate_cost(
            provider=provider,
            model=model,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            audio_sec=audio_sec,
            queries_count=queries_count,
            at=at,
        )
        if cost_usd is not None:
            # A provider that reports its own cost is authoritative; an unpriced
            # model would otherwise be recorded as free.
            cost = round(float(cost_usd), 6)
        record = UsageRecord(
            job_id=job_id,
            provider=provider,
            model=model,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            frames_processed=frames_processed,
            audio_sec=audio_sec,
            queries_count=queries_count,
            estimated_cost_usd=cost,
            stage=stage,
        )
        self.records.append(record)
        self._persist(record)
        logger.info(
            "Usage logged: job=%s provider=%s model=%s stage=%s input_tokens=%d "
            "output_tokens=%d cost=$%.6f",
            job_id, provider, model, stage or "-", input_tokens, output_tokens, cost
        )
        return record

    def total_cost_for_job(self, job_id: str) -> float:
        return sum(r.estimated_cost_usd for r in self.records if r.job_id == job_id)

    def spend_since(self, moment: datetime) -> float:
        """Estimated spend recorded at or after ``moment``."""
        return sum(r.estimated_cost_usd for r in self.records if r.timestamp >= moment)

    def spend_today(self) -> float:
        start = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
        return self.spend_since(start)

    def budget_status(self) -> BudgetStatus:
        """Whether the daily budget still allows a new analysis."""
        budget = self.daily_budget_usd
        spent = round(self.spend_today(), 6)
        remaining = round(budget - spent, 6)
        blocked = remaining <= 0
        message = None
        if blocked:
            message = (
                f"Daily budget reached: ${spent:.2f} of ${budget:.2f} spent today. "
                "New analyses are blocked until the budget resets or DAILY_BUDGET_USD is raised."
            )
        return BudgetStatus(
            blocked=blocked,
            spent_usd=spent,
            budget_usd=budget,
            remaining_usd=remaining,
            message=message,
        )

    def can_start_job(self) -> bool:
        return not self.budget_status().blocked

    def _persist(self, record: UsageRecord) -> None:
        """Best-effort write to usage_events so the Settings cost view has real data."""
        if not self.persist:
            return
        try:
            from db.client import get_db

            get_db().table("usage_events").insert({
                "job_id": record.job_id,
                "provider": record.provider,
                "model": record.model,
                "stage": record.stage,
                "input_tokens": record.input_tokens,
                "output_tokens": record.output_tokens,
                "frames_processed": record.frames_processed,
                "audio_sec": record.audio_sec,
                "estimated_cost_usd": record.estimated_cost_usd,
            }).execute()
        except Exception as exc:
            logger.debug("usage_events write skipped: %s", type(exc).__name__)

