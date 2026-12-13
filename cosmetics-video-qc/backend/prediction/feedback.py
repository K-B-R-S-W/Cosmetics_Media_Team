"""
prediction/feedback.py — Post-Publish Checkpoint Metrics Logger
Master Spec v1 (§17) + Phase 12
"""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from typing import Any

from db.client import get_db
from prediction.error_pct import error_pct_for_checkpoint, within_predicted_range
from scrapers.single_post import refetch_single_post_metrics

logger = logging.getLogger("prediction.feedback")

CHECKPOINTS = ("24h", "72h", "7d", "30d")

CHECKPOINT_HOURS = {
    "24h": 24,
    "72h": 72,
    "7d": 168,
    "30d": 720,
}


def log_actual_performance(
    prediction_run_id: str,
    checkpoint: str,
    actual_views: int,
    actual_likes: int = 0,
    actual_comments: int = 0,
    actual_shares: int = 0,
    actual_saves: int = 0,
    predicted_p25: int | None = None,
    predicted_p75: int | None = None,
    predicted_p50: int | None = None,
) -> dict[str, Any]:
    """
    Logs actual metrics for a specific post-publish checkpoint.
    Evaluates whether performance landed within the predicted range.
    """
    if checkpoint not in CHECKPOINTS:
        raise ValueError(f"Invalid checkpoint: {checkpoint}. Must be one of {CHECKPOINTS}")

    within_range = None
    error_pct = None
    if predicted_p25 is not None and predicted_p75 is not None:
        within_range = within_predicted_range(actual_views, predicted_p25, predicted_p75)
        # W6: one canonical rule (p50 baseline, 1 decimal) shared with the UI.
        error_pct = error_pct_for_checkpoint(
            actual_views, predicted_p50, predicted_p25, predicted_p75
        )

    eng_sum = actual_likes + actual_comments + actual_shares + actual_saves
    eng_rate = round(eng_sum / float(actual_views), 4) if actual_views > 0 else 0.0

    record = {
        "id": str(uuid.uuid4()),
        "prediction_run_id": prediction_run_id,
        "checkpoint": checkpoint,
        "recorded_at": datetime.now(timezone.utc).isoformat(),
        "actual_views": actual_views,
        "actual_likes": actual_likes,
        "actual_comments": actual_comments,
        "actual_shares": actual_shares,
        "actual_saves": actual_saves,
        "actual_engagement_rate": eng_rate,
        "within_predicted_range": within_range,
        "error_pct": error_pct,
    }

    logger.info("Logged actuals for run %s at %s: views=%d (within_range=%s, error=%.1f%%)",
                prediction_run_id, checkpoint, actual_views, within_range, error_pct or 0.0)
    return record


def get_prediction_actuals(
    records: list[dict[str, Any]],
    prediction_run_id: str | None = None,
) -> list[dict[str, Any]]:
    """Filters or retrieves logged checkpoint actuals."""
    if prediction_run_id is None:
        return records
    return [r for r in records if r.get("prediction_run_id") == prediction_run_id]


def evaluate_and_log_checkpoints(db: Any = None) -> list[dict[str, Any]]:
    """
    Scans active linked prediction runs, identifies past-due unlogged checkpoints,
    refetches metrics via single-post scrapers, logs actuals with deduplication,
    and triggers calibration recomputation.
    """
    if db is None:
        try:
            db = get_db()
        except Exception as e:
            logger.error("Database unavailable in evaluate_and_log_checkpoints: %s", e)
            return []

    try:
        runs_res = (
            db.table("prediction_runs")
            .select("id, platform, published_post_url, post_linked_at, published_at, p25_views, p50_views, p75_views, content_type, product_category, is_test")
            .eq("run_type", "automated_post_qc")
            .eq("is_test", False)
            .not_.is_("published_post_url", "null")
            .execute()
        )
        active_runs = [r for r in (runs_res.data or []) if not r.get("is_test")]
    except Exception as e:
        logger.error("Failed to query active prediction runs: %s", e)
        return []

    if not active_runs:
        return []

    now = datetime.now(timezone.utc)
    logged_results = []
    any_new_logs = False

    for run in active_runs:
        run_id = str(run["id"])
        pub_raw = run.get("published_at") or run.get("post_linked_at")
        post_url = run.get("published_post_url")
        platform = run.get("platform", "instagram")

        if not pub_raw or not post_url:
            continue

        try:
            pub_dt = datetime.fromisoformat(str(pub_raw).replace("Z", "+00:00"))
        except Exception:
            continue

        age_hours = (now - pub_dt).total_seconds() / 3600.0

        # Query already logged checkpoints to strictly prevent duplicate runs/Apify calls
        try:
            actuals_res = (
                db.table("prediction_actuals")
                .select("checkpoint")
                .eq("prediction_run_id", run_id)
                .execute()
            )
            existing_checkpoints = {r["checkpoint"] for r in (actuals_res.data or [])}
        except Exception as e:
            logger.warning("Could not read existing checkpoints for run %s: %s", run_id, e)
            existing_checkpoints = set()

        # Determine due and unlogged checkpoints
        due_checkpoints = [
            cp for cp, threshold in CHECKPOINT_HOURS.items()
            if age_hours >= threshold and cp not in existing_checkpoints
        ]

        if not due_checkpoints:
            continue

        # Single fetch per run iteration
        try:
            snapshot_metrics = refetch_single_post_metrics(platform=platform, post_url=post_url)
        except Exception as e:
            # A failed read is NOT "0 views": log nothing and try again on the next pass.
            logger.warning("Skipping run %s (%s): metrics unavailable: %s", run_id, platform, e)
            continue
        p25 = int(run.get("p25_views") or 0)
        p75 = int(run.get("p75_views") or 0)
        # W6: the stored median is the canonical baseline; p25/p75 are the fallback.
        p50 = int(run.get("p50_views") or 0) or None

        for cp in due_checkpoints:
            rec = log_actual_performance(
                prediction_run_id=run_id,
                checkpoint=cp,
                actual_views=snapshot_metrics["actual_views"],
                actual_likes=snapshot_metrics["actual_likes"],
                actual_comments=snapshot_metrics["actual_comments"],
                actual_shares=snapshot_metrics["actual_shares"],
                actual_saves=snapshot_metrics["actual_saves"],
                predicted_p25=p25,
                predicted_p75=p75,
                predicted_p50=p50,
            )

            try:
                db.table("prediction_actuals").insert(rec).execute()
                logged_results.append(rec)
                any_new_logs = True
            except Exception as e:
                logger.error("Failed to insert actuals for %s (%s): %s", run_id, cp, e)

    if any_new_logs:
        try:
            from prediction.calibration import PredictionCalibrator
            PredictionCalibrator.recompute_all_calibrations(db=db)
        except Exception as e:
            logger.error("Failed to recompute calibrations after logging: %s", e)

    return logged_results
