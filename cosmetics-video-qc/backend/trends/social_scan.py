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


def build_instagram_input(seeds: list[str], *, results_per_seed: int, results_cap: int) -> dict:
    keywords = [word for word in (clean_ig_keyword(seed) for seed in seeds) if word]
    return {
        "keywords": list(dict.fromkeys(keywords)),
        "maxResultsPerKeyword": int(results_per_seed),
        "maxResults": int(results_cap),
        "requireKeywordMatch": False,
        "includeRelatedTopics": False,
        "searchCreatorReels": False,
        "includeVideoUrl": False,
    }


def build_facebook_input(seeds: list[str], *, results_per_seed: int) -> dict:
    return {
        "categories": [str(seed).strip() for seed in seeds if str(seed).strip()],
        "searchType": "reels",
        "resultsLimit": int(results_per_seed),
    }


def build_input(platform: str, plan: ScanPlan) -> dict:
    if platform == "instagram":
        return build_instagram_input(
            plan.seeds,
            results_per_seed=plan.results_per_seed,
            results_cap=plan.results_cap,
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
) -> dict:
    """Execute one actor run for ``platform`` and return items plus cost metadata."""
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
    payload = build_input(platform, plan)
    if platform == "instagram" and not payload["keywords"]:
        return {"items": [], "run_meta": {"items": 0, "cost_usd": None}, "skipped": "no_seeds"}

    if caller is None:
        from competitors.apify_client import _call_actor_with_progress

        def progress_callback(count: int) -> None:
            report_phase(PHASE_COLLECTING, items=count)
            report_items(count)

        items = _call_actor_with_progress(
            WORKLOAD,
            ACTORS[platform],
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
