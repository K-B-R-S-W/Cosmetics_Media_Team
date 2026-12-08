from __future__ import annotations

import logging
import os
from datetime import datetime, timezone
from typing import Any, Callable

from competitors.apify_client import APIFY_RUN_DEADLINE_SEC
from prediction.checkpoint_policy import MAX_ATTEMPTS, format_utc_iso, parse_utc
from prediction.checkpoint_state import can_claim_job
from scrapers.stub_checkpoint_scraper import select_checkpoint_scraper

logger = logging.getLogger("prediction.checkpoint_jobs")

_TRUTHY = frozenset({"1", "true", "yes", "on"})
DEFAULT_DAILY_APIFY_BUDGET_USD = 5.0
LEASE_BUFFER_SECONDS = 600


def is_checkpoint_worker_enabled() -> bool:
    return (os.getenv("PREDICTION_CHECKPOINT_WORKER_ENABLED") or "").strip().lower() in _TRUTHY


def checkpoint_lease_seconds() -> int:
    return (4 * int(APIFY_RUN_DEADLINE_SEC)) + LEASE_BUFFER_SECONDS


def checkpoint_daily_apify_budget_usd() -> float:
    raw = (os.getenv("PREDICTION_CHECKPOINT_DAILY_APIFY_BUDGET_USD") or "").strip()
    if not raw:
        return DEFAULT_DAILY_APIFY_BUDGET_USD
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return DEFAULT_DAILY_APIFY_BUDGET_USD
    return max(0.0, value)


def _first_rpc_row(res: Any) -> dict[str, Any] | None:
    data = getattr(res, "data", res)
    if isinstance(data, list):
        return data[0] if data else None
    if isinstance(data, dict):
        return data
    return None


def checkpoint_apify_budget_status(
    db: Any,
    *,
    now: datetime | str | None = None,
) -> dict[str, Any]:
    cap = checkpoint_daily_apify_budget_usd()
    if cap <= 0.0:
        return {"blocked": True, "spend_usd": 0.0, "cap_usd": cap}

    now_dt = parse_utc(now) if now is not None else datetime.now(timezone.utc)
    day_start = now_dt.replace(hour=0, minute=0, second=0, microsecond=0)
    day_start_iso = format_utc_iso(day_start)

    try:
        res = (
            db.table("prediction_checkpoint_jobs")
            .select("apify_cost_usd")
            .gte("updated_at", day_start_iso)
            .not_.is_("apify_cost_usd", "null")
            .execute()
        )
        rows = getattr(res, "data", None) or []
    except Exception as exc:
        logger.warning("Could not read daily checkpoint Apify spend: %s", exc)
        return {"blocked": False, "spend_usd": 0.0, "cap_usd": cap, "error": str(exc)}

    spend = 0.0
    for row in rows:
        try:
            spend += float(row.get("apify_cost_usd") or 0.0)
        except (TypeError, ValueError):
            continue
    spend = round(spend, 6)
    return {
        "blocked": spend >= cap,
        "spend_usd": spend,
        "cap_usd": cap,
    }


def has_claimable_checkpoint_jobs(
    db: Any,
    *,
    now: datetime | str | None = None,
) -> bool:
    now_dt = parse_utc(now) if now is not None else datetime.now(timezone.utc)
    now_iso = format_utc_iso(now_dt)

    try:
        res = (
            db.table("prediction_checkpoint_jobs")
            .select("id, status, attempts, catch_up, locked_until, due_at, grace_ends_at, late_ends_at, next_attempt_at")
            .in_("status", ["pending", "retry", "running"])
            .lte("due_at", now_iso)
            .limit(50)
            .execute()
        )
        rows = getattr(res, "data", None) or []
    except Exception as exc:
        logger.warning("Failed to probe claimable checkpoint jobs: %s", exc)
        return False

    for row in rows:
        status = str(row.get("status") or "")
        attempts = int(row.get("attempts") or 0)
        if status == "running":
            locked_until = row.get("locked_until")
            if (
                locked_until is not None
                and parse_utc(locked_until) <= now_dt
                and not bool(row.get("catch_up"))
                and attempts < MAX_ATTEMPTS
                and now_dt <= parse_utc(row["grace_ends_at"])
            ):
                return True
            continue
        decision = can_claim_job(
            status=status,
            attempts=attempts,
            due_at=row["due_at"],
            grace_ends_at=row["grace_ends_at"],
            late_ends_at=row["late_ends_at"],
            next_attempt_at=row.get("next_attempt_at"),
            now=now_dt,
        )
        if decision.claimable:
            return True
    return False


def process_one_checkpoint_job(
    db: Any,
    worker_id: str,
    *,
    now_fn: Callable[[], datetime] | None = None,
    scraper_fn: Callable[..., dict[str, Any]] | None = None,
    use_stub_for_test: bool = False,
    recompute_calibration_fn: Callable[[Any], Any] | None = None,
) -> dict[str, Any]:
    clock = now_fn or (lambda: datetime.now(timezone.utc))
    now_iso = format_utc_iso(clock())

    try:
        db.rpc("sweep_prediction_checkpoint_jobs", {"p_now": now_iso}).execute()
    except Exception as exc:
        logger.warning("sweep_prediction_checkpoint_jobs failed: %s", exc)

    budget = checkpoint_apify_budget_status(db, now=now_iso)
    if budget["blocked"]:
        logger.warning(
            "Checkpoint Apify daily budget cap reached ($%.4f / $%.2f); skipping claim",
            budget["spend_usd"],
            budget["cap_usd"],
        )
        return {
            "did_work": False,
            "reason": "apify_budget_blocked",
            "budget": budget,
        }

    claim_res = db.rpc(
        "claim_due_prediction_checkpoint",
        {
            "p_worker_id": worker_id,
            "p_lease_seconds": checkpoint_lease_seconds(),
            "p_now": now_iso,
        },
    ).execute()
    job = _first_rpc_row(claim_res)
    if not job:
        return {"did_work": False, "reason": "idle"}

    job_id = str(job["id"])
    run_id = str(job["prediction_run_id"])
    lease_token = str(job["lease_token"])
    link_generation = int(job["link_generation"])
    checkpoint = str(job["checkpoint"])
    platform = job.get("platform")
    post_url = job.get("published_post_url")
    is_test = bool(job.get("is_test"))
    attempts = int(job.get("attempts") or 1)

    request_started_at = format_utc_iso(clock())
    try:
        if scraper_fn is not None:
            scrape = scraper_fn(platform, post_url)
        elif is_test and use_stub_for_test:
            stub = select_checkpoint_scraper(is_test=True, use_stub=True)
            scrape = stub(
                platform,
                post_url,
                is_test=True,
                attempt=attempts,
                now_fn=clock,
            )
        else:
            scraper = select_checkpoint_scraper(is_test=False, use_stub=False)
            scrape = scraper(platform, post_url, now_fn=clock)
    except Exception as exc:
        logger.warning("Checkpoint scrape raised for job %s (%s): %s", job_id, checkpoint, exc)
        scrape = {
            "ok": False,
            "metrics": None,
            "error_code": "scraper_exception",
            "error_message": str(exc)[:500],
            "retryable": True,
            "apify_run_id": None,
            "cost_usd": None,
            "request_started_at": request_started_at,
            "observed_at": format_utc_iso(clock()),
        }

    finish_iso = format_utc_iso(clock())
    metrics = scrape.get("metrics") if isinstance(scrape, dict) else None
    if isinstance(scrape, dict) and scrape.get("ok") is True and isinstance(metrics, dict) and metrics.get("actual_views") is not None:
        complete_res = db.rpc(
            "complete_prediction_checkpoint_job",
            {
                "p_job_id": job_id,
                "p_lease_token": lease_token,
                "p_expected_generation": link_generation,
                "p_observed_at": scrape.get("observed_at") or finish_iso,
                "p_actual_views": int(metrics["actual_views"]),
                "p_actual_likes": metrics.get("actual_likes"),
                "p_actual_comments": metrics.get("actual_comments"),
                "p_actual_shares": metrics.get("actual_shares"),
                "p_actual_saves": metrics.get("actual_saves"),
                "p_apify_run_id": scrape.get("apify_run_id"),
                "p_apify_cost_usd": scrape.get("cost_usd"),
                "p_request_started_at": scrape.get("request_started_at") or request_started_at,
                "p_now": finish_iso,
            },
        ).execute()
        comp = _first_rpc_row(complete_res) or {}
        ok = comp.get("ok") is True
        reason = comp.get("reason") or ("completed" if ok else "unknown")
        actual_status = comp.get("actual_status")
        calibration_recomputed = False

        if not ok:
            logger.warning(
                "complete_prediction_checkpoint_job refused for job %s (%s): reason=%s job_status=%s",
                job_id,
                checkpoint,
                reason,
                comp.get("job_status"),
            )
        elif actual_status == "on_time" and not is_test:
            try:
                if recompute_calibration_fn is not None:
                    recompute_calibration_fn(db)
                else:
                    from prediction.calibration import PredictionCalibrator

                    PredictionCalibrator.recompute_all_calibrations(db=db)
                calibration_recomputed = True
            except Exception as exc:
                logger.error("Failed to recompute calibrations after checkpoint %s: %s", job_id, exc)

        return {
            "did_work": True,
            "ok": ok,
            "reason": reason,
            "job_id": job_id,
            "prediction_run_id": run_id,
            "checkpoint": checkpoint,
            "actual_id": comp.get("actual_id"),
            "job_status": comp.get("job_status"),
            "actual_status": actual_status,
            "calibration_recomputed": calibration_recomputed,
            "is_test": is_test,
        }

    error_code = (scrape.get("error_code") if isinstance(scrape, dict) else None) or "scraper_error"
    error_message = (scrape.get("error_message") if isinstance(scrape, dict) else None) or error_code
    retryable = bool(scrape.get("retryable", True)) if isinstance(scrape, dict) else True

    fail_res = db.rpc(
        "fail_prediction_checkpoint_job",
        {
            "p_job_id": job_id,
            "p_lease_token": lease_token,
            "p_expected_generation": link_generation,
            "p_error_code": str(error_code),
            "p_error_message": str(error_message)[:500],
            "p_retryable": retryable,
            "p_apify_run_id": scrape.get("apify_run_id") if isinstance(scrape, dict) else None,
            "p_apify_cost_usd": scrape.get("cost_usd") if isinstance(scrape, dict) else None,
            "p_now": finish_iso,
        },
    ).execute()
    fail_row = _first_rpc_row(fail_res) or {}
    ok = fail_row.get("ok") is True
    reason = fail_row.get("reason") or ("failed" if ok else "unknown")
    if not ok:
        logger.warning(
            "fail_prediction_checkpoint_job refused for job %s (%s): reason=%s job_status=%s",
            job_id,
            checkpoint,
            reason,
            fail_row.get("job_status"),
        )
    return {
        "did_work": True,
        "ok": ok,
        "reason": reason,
        "job_id": job_id,
        "prediction_run_id": run_id,
        "checkpoint": checkpoint,
        "job_status": fail_row.get("job_status"),
        "next_attempt_at": fail_row.get("next_attempt_at"),
        "actual_status": None,
        "calibration_recomputed": False,
        "is_test": is_test,
    }
