from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Callable

from prediction.checkpoint_policy import (
    canonical_checkpoint_platform,
    format_utc_iso,
    is_supported_platform,
)
from scrapers.single_post import _host_matches_platform, fetch_checkpoint_post_metrics

STUB_SCENARIOS: dict[str, dict[str, Any]] = {
    "ok": {
        "ok": True,
        "metrics": {
            "actual_views": 15000,
            "actual_likes": 600,
            "actual_comments": 45,
            "actual_shares": 30,
            "actual_saves": 80,
        },
        "error_code": None,
        "retryable": False,
    },
    "zero_views": {
        "ok": True,
        "metrics": {
            "actual_views": 0,
            "actual_likes": 0,
            "actual_comments": 0,
            "actual_shares": 0,
            "actual_saves": 0,
        },
        "error_code": None,
        "retryable": False,
    },
    "missing_views": {
        "ok": False,
        "metrics": None,
        "error_code": "metric_unavailable",
        "retryable": True,
    },
    "retryable_error": {
        "ok": False,
        "metrics": None,
        "error_code": "provider_error",
        "retryable": True,
    },
    "non_retryable_error": {
        "ok": False,
        "metrics": None,
        "error_code": "invalid_url",
        "retryable": False,
    },
}


def _scenario_from_url(post_url: str) -> str:
    lower = post_url.lower()
    if "stub-zero-views" in lower:
        return "zero_views"
    if "stub-missing-views" in lower:
        return "missing_views"
    if "stub-fail-retryable" in lower:
        return "retryable_error"
    if "stub-fail-permanent" in lower:
        return "non_retryable_error"
    return "ok"


def stub_fetch_checkpoint_post_metrics(
    platform: str | None,
    post_url: str | None,
    *,
    is_test: bool,
    scenario: str | None = None,
    attempt: int = 1,
    sequence: list[str] | None = None,
    observed_at: datetime | str | None = None,
    now_fn: Callable[[], datetime] | None = None,
) -> dict[str, Any]:
    if is_test is not True:
        raise PermissionError("Stub checkpoint scraper is strictly restricted to is_test=True runs.")

    clock = now_fn or (lambda: datetime.now(timezone.utc))
    request_started_at = format_utc_iso(clock())
    obs_iso = (
        format_utc_iso(observed_at)
        if isinstance(observed_at, datetime)
        else (str(observed_at).strip() if observed_at else format_utc_iso(clock()))
    )

    canonical_platform = canonical_checkpoint_platform(platform)
    if not canonical_platform or not is_supported_platform(canonical_platform):
        return {
            "ok": False,
            "metrics": None,
            "error_code": "unsupported_platform",
            "retryable": False,
            "apify_run_id": None,
            "cost_usd": 0.0,
            "request_started_at": request_started_at,
            "observed_at": None,
        }

    clean_url = str(post_url or "").strip()
    if not clean_url or not _host_matches_platform(clean_url, canonical_platform):
        return {
            "ok": False,
            "metrics": None,
            "error_code": "invalid_url",
            "retryable": False,
            "apify_run_id": None,
            "cost_usd": 0.0,
            "request_started_at": request_started_at,
            "observed_at": None,
        }

    chosen = scenario
    if sequence:
        idx = max(0, min(int(attempt) - 1, len(sequence) - 1))
        chosen = sequence[idx]
    if not chosen:
        chosen = _scenario_from_url(clean_url)

    template = STUB_SCENARIOS.get(chosen)
    if template is None:
        raise ValueError(f"Unknown stub checkpoint scenario: {chosen!r}")

    return {
        "ok": bool(template["ok"]),
        "metrics": dict(template["metrics"]) if template["metrics"] is not None else None,
        "error_code": template["error_code"],
        "retryable": bool(template["retryable"]),
        "apify_run_id": f"stub-{canonical_platform}-{chosen}-a{attempt}",
        "cost_usd": 0.0,
        "request_started_at": request_started_at,
        "observed_at": obs_iso,
    }


def select_checkpoint_scraper(*, is_test: bool, use_stub: bool = False) -> Callable[..., dict[str, Any]]:
    if is_test is True and use_stub is True:
        return stub_fetch_checkpoint_post_metrics
    return fetch_checkpoint_post_metrics
