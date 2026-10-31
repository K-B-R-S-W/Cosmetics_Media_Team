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

# Standard Rates per 1M tokens or unit
PROVIDER_RATES = {
    "gemini-3.7-flash": {"input_per_1m": 0.10, "output_per_1m": 0.40},
    "gemini-1.5-flash": {"input_per_1m": 0.075, "output_per_1m": 0.30},
    "groq-whisper-large-v3": {"per_audio_minute": 0.00185},
    "acrcloud": {"per_query": 0.005},
    "songfinder": {"per_query": 0.002},
    "apify": {"per_compute_unit": 0.25},
}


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


class CostRouter:
    """Manages API usage tracking, ledger recording, and spending guardrails."""

    def __init__(self, daily_budget_usd: float = 20.0):
        self._default_budget = daily_budget_usd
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
        return float(os.getenv("DAILY_BUDGET_USD", self._default_budget))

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
    ) -> float:
        rate = PROVIDER_RATES.get(model) or PROVIDER_RATES.get(provider)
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
    ) -> UsageRecord:
        cost = self.calculate_cost(
            provider=provider,
            model=model,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            audio_sec=audio_sec,
            queries_count=queries_count,
        )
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
        )
        self.records.append(record)
        logger.info(
            "Usage logged: job=%s provider=%s model=%s cost=$%.6f",
            job_id, provider, model, cost
        )
        return record

    def total_cost_for_job(self, job_id: str) -> float:
        return sum(r.estimated_cost_usd for r in self.records if r.job_id == job_id)
