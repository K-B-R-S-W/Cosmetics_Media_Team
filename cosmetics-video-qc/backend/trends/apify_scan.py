"""The Apify scan for Trends.

Only this module builds the actor input and only this module touches the token
pool, so the cap accounting and the exact input shape live in one place.

The workload is ``trends``, which resolves ``APIFY_API_TOKEN_TRENDS_1`` then ``_2``
through the existing ``_get_tokens``. No other workload's tokens can be reached
from here: the caller is given ``WORKLOAD`` and nothing else.

PROGRESS (STEP A1). Trends starts the actor run asynchronously and polls it, so the
page can show a real item count. That path lives in
``competitors.apify_client._call_actor_with_progress`` and is used by Trends only;
``_call_actor_with_failover`` is untouched for every competitor workload. The scan
reports two phases through ``on_phase``:

    collecting  once the run exists; then the real dataset count as it grows
    scoring     once the items are in hand (the worker reports the rest)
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
    TRENDS_DATASET_DEADLINE_SEC,
    TRENDS_POLL_INTERVAL_SEC,
    VIDEO_SEARCH_DATE_FILTER,
    VIDEO_SEARCH_SORTING,
    WORKLOAD,
)
from trends.progress import PHASE_COLLECTING, PHASE_SCORING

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


def run_scan(
    plan: ScanPlan,
    *,
    caller: Callable[..., list[dict]] | None = None,
    on_phase: Callable[..., None] | None = None,
    on_items: Callable[[int], None] | None = None,
) -> dict:
    """Execute one actor run and return the items plus the cost metadata.

    ``caller`` exists so tests can run this path with no network and no spend. In
    production it is ``apify_client._call_actor_with_progress`` bound to the
    ``trends`` workload.

    ``on_phase(name, items=None)`` and ``on_items(count)`` are best-effort progress
    callbacks: every exception from them is swallowed here, because a progress write
    must never fail or slow a scan.
    """
    if not plan.seeds:
        return {"items": [], "run_meta": {"items": 0, "cost_usd": None}, "skipped": "no_seeds"}

    def report_phase(phase: str, items: Any = None) -> None:
        if on_phase is None:
            return
        try:
            if items is None:
                on_phase(phase)
            else:
                on_phase(phase, items=items)
        except Exception:  # noqa: BLE001 - progress never fails a scan
            logger.debug("Scan phase report skipped for %s", phase, exc_info=False)

    def report_items(count: Any) -> None:
        if on_items is None:
            return
        try:
            on_items(count)
        except Exception:  # noqa: BLE001 - progress never fails a scan
            logger.debug("Scan item report skipped", exc_info=False)

    run_meta: dict[str, Any] = {}
    payload = build_input(plan.seeds, results_per_seed=plan.results_per_seed)

    if caller is None:
        from competitors.apify_client import _call_actor_with_progress

        def progress_callback(count: int) -> None:
            # The real count from the dataset the run is writing into.
            report_phase(PHASE_COLLECTING, items=count)
            report_items(count)

        items = _call_actor_with_progress(
            WORKLOAD,
            ACTOR_ID,
            payload,
            run_meta,
            poll_interval_sec=TRENDS_POLL_INTERVAL_SEC,
            dataset_deadline_sec=TRENDS_DATASET_DEADLINE_SEC,
            expected_items=plan.requested_results,
            on_progress=progress_callback,
        )
    else:
        items = caller(payload, run_meta)

    report_phase(PHASE_SCORING)

    # A hard cap on rows even if the actor over-delivers.
    if len(items) > plan.results_cap:
        logger.info("Scan returned %s items; trimming to the %s cap", len(items), plan.results_cap)
        items = items[: plan.results_cap]
    run_meta.setdefault("items", len(items))
    return {"items": items, "run_meta": run_meta}


__all__ = ["ScanPlan", "build_input", "build_plan", "run_scan"]
