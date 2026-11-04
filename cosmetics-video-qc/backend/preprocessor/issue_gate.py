"""preprocessor/issue_gate.py — the only door an editor-facing issue may come through.

P5 Part 1. The Issues list may contain ONLY entries produced by
``run_qc_checks``. Classification, camera events, the transcript, intelligence,
prediction, the judge and raw Gemini text can NEVER create an issue: they do not
carry ``source == "qc_check"``, so this gate drops them.

A candidate becomes an issue only when all of these hold:

* ``source`` is ``"qc_check"``;
* ``check_id`` is registered in ``backend/qc_thresholds.json`` AND enabled;
* the evidence is valid: ``{status: "measured", values: {...}}`` with a non-empty
  ``values`` mapping.

Everything else is dropped with the warning ``issue_dropped_unregistered``. That
warning is deliberately NOT degrading: a dropped candidate is the gate doing its
job, not a broken report.

Flow: run_qc_checks -> issue_gate -> approved issues -> qc_judge -> verdict and
counts only. The report builder, the judge input, the history Must-Fix count and
the PDF all read the issues through this module.
"""

from __future__ import annotations

import logging
from typing import Any

from preprocessor.qc_checks import load_thresholds

logger = logging.getLogger("preprocessor.issue_gate")

QC_SOURCE = "qc_check"
DROP_WARNING = "issue_dropped_unregistered"
VALID_EVIDENCE_STATUS = "measured"


def registered_checks(config: dict[str, Any] | None = None) -> dict[str, dict[str, Any]]:
    """The ENABLED check ids from qc_thresholds.json (id -> entry)."""
    try:
        data = config if config is not None else load_thresholds()
    except (OSError, ValueError) as exc:
        logger.warning("qc_thresholds.json could not be read (%s): no check is registered", exc)
        return {}
    checks = data.get("checks") if isinstance(data, dict) else None
    if not isinstance(checks, dict):
        return {}
    return {
        str(check_id): entry
        for check_id, entry in checks.items()
        if isinstance(entry, dict) and entry.get("enabled")
    }


def _valid_evidence(evidence: Any) -> bool:
    if not isinstance(evidence, dict):
        return False
    if str(evidence.get("status") or "").strip().lower() != VALID_EVIDENCE_STATUS:
        return False
    values = evidence.get("values")
    return isinstance(values, dict) and bool(values)


def drop_reason(candidate: Any, registry: dict[str, dict[str, Any]]) -> str | None:
    """Why this candidate may not become an issue; None means it is approved."""
    if not isinstance(candidate, dict):
        return "not an object"
    if str(candidate.get("source") or "") != QC_SOURCE:
        return f"source is {candidate.get('source') or 'missing'}, not {QC_SOURCE}"
    check_id = str(candidate.get("check_id") or "")
    if check_id not in registry:
        return f"check_id {check_id or 'missing'} is not a registered enabled check"
    if not _valid_evidence(candidate.get("evidence")):
        return "evidence is not a measured value set"
    return None


def assemble_issues(
    candidates: Any,
    config: dict[str, Any] | None = None,
    *,
    stage: str = "qc_checks",
) -> dict[str, Any]:
    """Keep only registered, enabled, measured qc_check candidates.

    Returns ``{"issues": [...], "dropped": [{"reason", "title", "check_id"}],
    "dropped_count": int}``. Dropping logs ``issue_dropped_unregistered`` and never
    degrades the report.
    """
    registry = registered_checks(config)
    issues: list[dict[str, Any]] = []
    dropped: list[dict[str, Any]] = []
    for candidate in candidates if isinstance(candidates, list) else []:
        reason = drop_reason(candidate, registry)
        if reason is None:
            issues.append(candidate)
            continue
        title = str(candidate.get("title") or "") if isinstance(candidate, dict) else ""
        check_id = str(candidate.get("check_id") or "") if isinstance(candidate, dict) else ""
        dropped.append({"reason": reason, "title": title, "check_id": check_id})
        logger.warning(
            "%s stage=%s check_id=%s title=%r reason=%s",
            DROP_WARNING, stage, check_id or "?", title or "?", reason,
        )
    return {"issues": issues, "dropped": dropped, "dropped_count": len(dropped)}


def is_approved_issue(item: Any, config: dict[str, Any] | None = None) -> bool:
    """True when a saved finding is a registered, enabled, measured QC issue."""
    return drop_reason(item, registered_checks(config)) is None


def approved_issues(
    artifacts: dict[str, Any] | None,
    config: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """The approved issues of a saved report (``artifacts.findings.items``).

    This is what the report builder, the PDF and the history Must-Fix count read.
    A saved finding that is not an approved QC issue is not shown.
    """
    data = artifacts if isinstance(artifacts, dict) else {}
    registry = registered_checks(config)
    qc = data.get("findings") if isinstance(data.get("findings"), dict) else {}
    items = qc.get("items") or qc.get("findings") or []
    approved: list[dict[str, Any]] = []
    for item in items if isinstance(items, list) else []:
        if drop_reason(item, registry) is None:
            approved.append(item)
    return approved


def count_by_severity(items: list[dict[str, Any]]) -> dict[str, int]:
    """MUST_FIX / RECOMMENDED / STRATEGIC counts of approved issues only."""
    counts = {"MUST_FIX": 0, "RECOMMENDED": 0, "STRATEGIC": 0}
    for item in items if isinstance(items, list) else []:
        severity = str(item.get("severity") or "").upper()
        if severity in counts:
            counts[severity] += 1
    return counts
