"""The Instagram and Facebook scans for Trends (Apify, ``trends`` token pool).

* Instagram: ``deepmine/instagram-reels-search``. Only single-word keywords work, so
  every seed is reduced to one lower-case word with no ``#`` (see ``clean_ig_keyword``).
* Facebook: ``apify/facebook-search-scraper`` with ``searchType=reels``.

Same contract as ``apify_scan.run_scan``: one capped actor run, the items plus the
cost metadata, best-effort progress callbacks, and a hard cap on returned rows.
Tests inject ``caller`` so nothing touches the network or spends money.
"""

from __future__ import annotations

import logging
import re
from typing import Any, Callable

from trends.apify_scan import ScanPlan
from trends.constants import (
    FACEBOOK_ACTOR_ID,
    INSTAGRAM_ACTOR_ID,
    TRENDS_DATASET_DEADLINE_SEC,
    TRENDS_POLL_INTERVAL_SEC,
    WORKLOAD,
)
from trends.progress import PHASE_COLLECTING, PHASE_SCORING

logger = logging.getLogger("trends.social_scan")

ACTORS = {"instagram": INSTAGRAM_ACTOR_ID, "facebook": FACEBOOK_ACTOR_ID}


def clean_ig_keyword(term: Any) -> str:
    """One lower-case word, no '#': the only shape the Instagram actor answers."""
    text = str(term or "").strip().lower().lstrip("#")
    text = re.sub(r"[^\w]+", "", text, flags=re.UNICODE)
    return text


def build_instagram_input(
    seeds: list[str],
    *,
    results_per_seed: int,
    results_cap: int,
    window_days: int | None = None,
) -> dict:
    keywords = [word for word in (clean_ig_keyword(seed) for seed in seeds) if word]
    payload = {
        "keywords": list(dict.fromkeys(keywords)),
        "maxResultsPerKeyword": int(results_per_seed),
        "maxResults": int(results_cap),
        "requireKeywordMatch": False,
        # A topic holds only about 45 reels, and "last 30 days" removes most of them: with
        # these two off, 6 sources returned 18 reels in total (measured). On, the same
        # sources fill their limit (60 of 60 in a test), at under a cent per ten reels.
        "includeRelatedTopics": True,
        "searchCreatorReels": True,
        "includeVideoUrl": False,
    }
    if window_days:
        # Without this the actor returns the all-time top reels for a keyword (all
        # months or years old). It only honours the age limit for single-word keywords.
        payload["maxAgeDays"] = int(window_days)
    return payload


def build_facebook_input(seeds: list[str], *, results_per_seed: int) -> dict:
    return {
        "categories": [str(seed).strip() for seed in seeds if str(seed).strip()],
        "searchType": "reels",
        "resultsLimit": int(results_per_seed),
    }


def build_input(platform: str, plan: ScanPlan, *, window_days: int | None = None) -> dict:
    if platform == "instagram":
        return build_instagram_input(
            plan.seeds,
            results_per_seed=plan.results_per_seed,
            results_cap=plan.results_cap,
            window_days=window_days,
        )
    if platform == "facebook":
        return build_facebook_input(plan.seeds, results_per_seed=plan.results_per_seed)
    raise ValueError(f"Not an Apify social platform: {platform}")


def run_social_scan(
    platform: str,
    plan: ScanPlan,
    *,
    caller: Callable[..., list[dict]] | None = None,
    on_phase: Callable[..., None] | None = None,
    on_items: Callable[[int], None] | None = None,
    window_days: int | None = None,
) -> dict:
    """Execute the actor run(s) for ``platform`` and return items plus cost metadata.

    Instagram is one run for all keywords. Facebook is ONE RUN PER SEARCH TERM: the
    actor's ``resultsLimit`` caps the whole run, so a single run for five terms would
    only ever search the first one.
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
    if platform == "instagram":
        payloads = [build_input(platform, plan, window_days=window_days)]
        if not payloads[0]["keywords"]:
            return {"items": [], "run_meta": {"items": 0, "cost_usd": None}, "skipped": "no_seeds"}
    else:
        payloads = [
            build_facebook_input([seed], results_per_seed=plan.results_per_seed)
            for seed in plan.seeds
        ]

    items: list[dict] = []
    total_cost: float | None = None
    for payload in payloads:
        meta: dict[str, Any] = {}
        offset = len(items)
        if caller is None:
            from competitors.apify_client import _call_actor_with_progress

            def progress_callback(count: int, _offset: int = offset) -> None:
                report_phase(PHASE_COLLECTING, items=_offset + count)
                report_items(_offset + count)

            got = _call_actor_with_progress(
                WORKLOAD,
                ACTORS[platform],
                payload,
                meta,
                poll_interval_sec=TRENDS_POLL_INTERVAL_SEC,
                dataset_deadline_sec=TRENDS_DATASET_DEADLINE_SEC,
                expected_items=plan.requested_results,
                on_progress=progress_callback,
            )
        else:
            got = caller(payload, meta)
        items.extend(got)
        if meta.get("cost_usd") is not None:
            total_cost = (total_cost or 0.0) + float(meta["cost_usd"])
        for key, value in meta.items():
            run_meta.setdefault(key, value)
    run_meta["cost_usd"] = total_cost

    report_phase(PHASE_SCORING)
    if len(items) > plan.results_cap:
        items = items[: plan.results_cap]
    run_meta.setdefault("items", len(items))
    return {"items": items, "run_meta": run_meta}


__all__ = [
    "ACTORS",
    "build_facebook_input",
    "build_input",
    "build_instagram_input",
    "clean_ig_keyword",
    "run_social_scan",
]
