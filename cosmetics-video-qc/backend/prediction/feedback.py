"""
prediction/feedback.py — Post-Publish Checkpoint Metrics Logger
Master Spec v1 (§17) + Phase 12
"""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from typing import Any

from prediction.error_pct import error_pct_for_checkpoint, within_predicted_range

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
