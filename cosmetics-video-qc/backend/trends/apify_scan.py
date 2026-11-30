"""The Apify scan for Trends.

Only this module builds the actor input and only this module touches the token
pool, so the cap accounting and the exact input shape live in one place.

The workload is ``trends``, which resolves ``APIFY_API_TOKEN_TRENDS_1`` then ``_2``
through the existing ``_get_tokens``. No other workload's tokens can be reached
from here: ``_call_actor_with_failover`` is given ``WORKLOAD`` and nothing else.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any, Callable

from trends.constants import (
    ACTOR_ID,
    DEFAULT_RESULTS_PER_SEED,
    PROXY_COUNTRY_CODE,
    SEARCH_SECTION,
    SUBTITLES_OPTION,
    VIDEO_SEARCH_DATE_FILTER,
    VIDEO_SEARCH_SORTING,
    WORKLOAD,
)

logger = logging.getLogger("trends.apify_scan")


@dataclass(frozen=True)
class ScanPlan:
    """What one scan will ask for, already capped."""

    seeds: list[str]
    results_per_seed: int
    results_cap: int
    spend_cap_usd: float
    cost_per_result_usd: float

    @property
    def requested_results(self) -> int:
        return min(len(self.seeds) * self.results_per_seed, self.results_cap)

    @property
    def estimated_cost_usd(self) -> float:
        return round(self.requested_results * self.cost_per_result_usd, 4)

    def within_budget(self) -> bool:
        return self.estimated_cost_usd <= self.spend_cap_usd


def build_input(seeds: list[str], *, results_per_seed: int) -> dict:
    """The exact actor input. Pinned by a unit test so a rename cannot slip in.

    ``shouldDownloadVideos`` is False for the scan: covers are fetched by us and a
    video is only downloaded when a shortlist actually asks for one.
    """
    return {
        "searchQueries": list(seeds),
        "searchSection": SEARCH_SECTION,
        "videoSearchSorting": VIDEO_SEARCH_SORTING,
        "videoSearchDateFilter": VIDEO_SEARCH_DATE_FILTER,
        "resultsPerPage": int(results_per_seed),
        "shouldDownloadVideos": False,
        "shouldDownloadCovers": False,
        "downloadSubtitlesOptions": SUBTITLES_OPTION,
        "proxyCountryCode": PROXY_COUNTRY_CODE,
    }


def build_plan(
    seeds: list[str],
    *,
    results_per_seed: int = DEFAULT_RESULTS_PER_SEED,
    results_cap: int,
    spend_cap_usd: float,
    cost_per_result_usd: float,
) -> ScanPlan:
    """Clamp the per-seed count to the cap before any money is spent."""
    clean_seeds = [str(seed).strip() for seed in seeds if str(seed).strip()]
    per_seed = max(1, int(results_per_seed))
    capped = max(1, int(results_cap))
    # resultsPerPage is per seed, so the cap is enforced by trimming the seed list
    # only when the product exceeds it; otherwise the per-seed count is reduced.
    if clean_seeds and len(clean_seeds) * per_seed > capped:
        per_seed = max(1, capped // len(clean_seeds))
    return ScanPlan(
        seeds=clean_seeds,
        results_per_seed=per_seed,
        results_cap=capped,
        spend_cap_usd=float(spend_cap_usd),
        cost_per_result_usd=float(cost_per_result_usd),
    )


def run_scan(plan: ScanPlan, *, caller: Callable[..., list[dict]] | None = None) -> dict:
    """Execute one actor run and return the items plus the cost metadata.

    ``caller`` exists so tests can run this path with no network and no spend. In
    production it is ``apify_client._call_actor_with_failover`` bound to the
    ``trends`` workload.
    """
    if not plan.seeds:
        return {"items": [], "run_meta": {"items": 0, "cost_usd": None}, "skipped": "no_seeds"}

    run_meta: dict[str, Any] = {}
    if caller is None:
        from competitors.apify_client import _call_actor_with_failover

        def caller(payload: dict, meta: dict) -> list[dict]:  # type: ignore[misc]
            return _call_actor_with_failover(WORKLOAD, ACTOR_ID, payload, meta)

        items = caller(build_input(plan.seeds, results_per_seed=plan.results_per_seed), run_meta)
    else:
        items = caller(build_input(plan.seeds, results_per_seed=plan.results_per_seed), run_meta)

    # A hard cap on rows even if the actor over-delivers.
    if len(items) > plan.results_cap:
        logger.info("Scan returned %s items; trimming to the %s cap", len(items), plan.results_cap)
        items = items[: plan.results_cap]
    run_meta.setdefault("items", len(items))
    return {"items": items, "run_meta": run_meta}


__all__ = ["ScanPlan", "build_input", "build_plan", "run_scan"]
