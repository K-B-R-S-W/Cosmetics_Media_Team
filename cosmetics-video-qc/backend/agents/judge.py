"""
agents/judge.py — Evidence Fusion & QC Judge Engine with Hard Prediction Gate
Master Spec v1 (§3, §6, §11)
"""
from __future__ import annotations

import hashlib
import logging
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

logger = logging.getLogger("agents.judge")


def _rules_json_sha(path: str = "rules.json") -> str:
    target_path = Path(path)
    if not target_path.exists():
        env_p = os.getenv("RULES_JSON_PATH")
        if env_p and Path(env_p).exists():
            target_path = Path(env_p)
        else:
            default_p = Path(__file__).resolve().parent.parent / "rules.json"
            if default_p.exists():
                target_path = default_p

    try:
        with open(target_path, "rb") as f:
            return hashlib.sha256(f.read()).hexdigest()[:8]
    except Exception:
        return "default0"



def evaluate_qc_report(
    video: dict[str, Any],
    platform: str,
    raw_findings: list[dict[str, Any]],
    classification: dict[str, Any] | None = None,
    rules_json_path: str = "rules.json"
) -> dict[str, Any]:
    """
    Fuses findings across all categories, formats against the standardized finding schema,
    assigns verdict, and enforces the strict Prediction Gate.

    P3.3 B1 (fail closed): ``raw_findings`` that is not a list of dicts is reported as
    ``judge_response_invalid_shape`` in ``warnings`` instead of crashing or pretending
    the review found nothing.
    """
    warnings: list[str] = []
    if not isinstance(raw_findings, list) or not all(
        isinstance(item, dict) for item in raw_findings
    ):
        logger.warning(
            "QC judge got an unusable findings shape (%s); nothing was judged",
            type(raw_findings).__name__,
        )
        raw_findings = []
        warnings.append("judge_response_invalid_shape")

    normalized_findings = []
    for f in raw_findings:
        f_id = f.get("id") or str(uuid.uuid4())
        sev = str(f.get("severity", "RECOMMENDED")).upper()
        if sev not in ("MUST_FIX", "RECOMMENDED", "STRATEGIC"):
            sev = "RECOMMENDED"

        cat = str(f.get("category", "visual")).lower()
        if cat not in ("visual", "audio", "brand", "content", "music"):
            cat = "content"

        start_sec = f.get("timestamp_start_sec") if f.get("timestamp_start_sec") is not None else f.get("timestamp_start")
        end_sec = f.get("timestamp_end_sec") if f.get("timestamp_end_sec") is not None else f.get("timestamp_end")

        normalized_findings.append({
            "id": f_id,
            "title": f.get("title", "Finding"),
            "severity": sev,
            "category": cat,
            # P5 Part 1: the issue gate needs these two to tell a measured QC check
            # apart from anything else (which it drops).
            "source": f.get("source"),
            "check_id": f.get("check_id"),
            "timestamp_start": float(start_sec) if start_sec is not None else None,
            "timestamp_end": float(end_sec) if end_sec is not None else None,
            "description": f.get("description", ""),
            "evidence": f.get("evidence") or {},
            "sources": f.get("sources") or [f.get("agent", "analyzer")],
            "confidence": float(f["confidence"]) if f.get("confidence") is not None else None,
            "rule_id": f.get("rule_id"),
            "recommendation": f.get("recommendation", "")
        })

    # Sort findings chronologically, nulls last
    normalized_findings.sort(
        key=lambda x: (x["timestamp_start"] is None, x["timestamp_start"] or 0)
    )

    counts = {"MUST_FIX": 0, "RECOMMENDED": 0, "STRATEGIC": 0}
    for f in normalized_findings:
        counts[f["severity"]] += 1

    # Verdict assignment
    if counts["MUST_FIX"] > 0:
        verdict = "NEEDS_FIXES"
    elif counts["RECOMMENDED"] > 0:
        verdict = "STRATEGIC_REVIEW"
    else:
        verdict = "READY"

    # Prediction Gate (Master Spec §11)
    # Any unresolved MUST FIX strictly blocks prediction calculation.
    if counts["MUST_FIX"] > 0:
        prediction_status = "LOCKED_MUST_FIX"
        prediction_message = f"Resolve {counts['MUST_FIX']} Must-Fix issue(s) to unlock prediction."
    else:
        prediction_status = "UNLOCKED"
        prediction_message = "All Must-Fix requirements passed. Prediction unlocked."

    return {
        "video_id": video.get("id"),
        "filename": video.get("filename"),
        "platform": platform,
        "verdict": verdict,
        "must_fix_count": counts["MUST_FIX"],
        "recommended_count": counts["RECOMMENDED"],
        "strategic_count": counts["STRATEGIC"],
        "prediction_status": prediction_status,
        "prediction_message": prediction_message,
        "findings": normalized_findings,
        "classification": classification or {},
        "rules_version": _rules_json_sha(rules_json_path),
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "warnings": warnings,
    }
