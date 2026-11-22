"""preprocessor/issue_gate.py — the only door an editor-facing issue may come through.

P5 Part 1. The Issues list may contain ONLY entries produced by
``run_qc_checks``. Classification, camera events, the transcript, intelligence,
prediction, the judge and raw Gemini text can NEVER create an issue.

P5 ISSUES fix (one trusted boundary):

* ``run_qc_checks`` returns ``QCIssue`` objects only, and ``assemble_issues`` is
  the ONLY place that checks that type identity. At this boundary a candidate
  becomes an issue only when ALL of these hold:

  - it is exactly a ``QCIssue`` (a plain dict is dropped even with ``source`` set,
    and so is a subclass of ``QCIssue`` — the gate trusts the type, not a string);
  - its ``check_id`` is registered in ``backend/qc_thresholds.json`` AND enabled;
  - its evidence is ``{status: "measured", values: {...}}`` with a non-empty
    ``values`` mapping.

  ``source`` is not configurable: :meth:`preprocessor.qc_checks.QCIssue.as_issue`
  always writes the constant ``"qc_check"``, so a saved issue cannot claim any
  other provenance.

  The gate then SERIALIZES the object to a plain dict. After this point the
  report, the PDF, the history and the Analyzer hold plain dicts only, and a
  saved or JSON-loaded issue is never required to be a QCIssue.

Everything else is dropped with the warning ``issue_dropped_unregistered``. That
warning is deliberately NOT degrading: a dropped candidate is the gate doing its
job, not a broken report.

Flow: run_qc_checks -> issue_gate -> approved issues -> qc_judge -> verdict and
counts only. The report builder, the history Must-Fix count and the PDF read the
saved issues through :func:`approved_issues`, which validates the plain dicts and
never asks for a type.
"""

from __future__ import annotations

import logging
from typing import Any

from preprocessor.qc_checks import OPTIONAL_CHECKS as OPTIONAL_CHECK_IDS
from preprocessor.qc_checks import QC_SOURCE, QCIssue, load_thresholds

logger = logging.getLogger("preprocessor.issue_gate")

DROP_WARNING = "issue_dropped_unregistered"
VALID_EVIDENCE_STATUS = "measured"
NOT_A_QC_ISSUE = "not a QCIssue from run_qc_checks"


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


def config_with_snapshot(artifacts: dict[str, Any] | None) -> dict[str, Any] | None:
    """The config a SAVED report must be re-validated against (RUN 2 / W8).

    A report carries ``artifacts.optional_checks``: the per-job state of the
    allow-listed checks. Re-validating against today's global file would drop an
    issue that was legitimately produced under a per-job selection (or invent one).
    When the snapshot exists, the optional checks take its values and every other
    check keeps the global setting. Without a snapshot (older reports) this returns
    None, so ``registered_checks`` falls back to the global file exactly as before.
    """
    if not isinstance(artifacts, dict):
        return None
    snapshot = artifacts.get("optional_checks")
    if not isinstance(snapshot, dict):
        return None
    try:
        base = load_thresholds()
    except (OSError, ValueError):
        return None
    checks = base.get("checks")
    if not isinstance(checks, dict):
        return None
    for check_id, enabled in snapshot.items():
        entry = checks.get(check_id)
        if isinstance(entry, dict) and check_id in OPTIONAL_CHECK_IDS:
            entry["enabled"] = bool(enabled)
    return base


def _valid_evidence(evidence: Any) -> bool:
    if not isinstance(evidence, dict):
        return False
    if str(evidence.get("status") or "").strip().lower() != VALID_EVIDENCE_STATUS:
        return False
    values = evidence.get("values")
    return isinstance(values, dict) and bool(values)


def drop_reason(candidate: Any, registry: dict[str, dict[str, Any]]) -> str | None:
    """Why this SAVED (plain dict) issue may not be shown; None means approved.

    P5 ISSUES fix: this is used for issues that already went through the gate and
    were saved (a report row, the PDF input, a JSON file). It never asks for a
    ``QCIssue`` type — after the gate everything is a plain dict.
    """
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


def qc_issue_drop_reason(issue: Any, registry: dict[str, dict[str, Any]]) -> str | None:
    """Why this candidate may not become an issue; None means it is approved.

    P5 ISSUES fix: the qc_checks boundary accepts ``QCIssue`` instances ONLY, and
    it asks for the EXACT type: ``isinstance`` would let a subclass with the same
    fields through, so the identity check is ``type(issue) is QCIssue``. This is
    the one and only place in the codebase that checks that identity.
    """
    if type(issue) is not QCIssue:
        return NOT_A_QC_ISSUE
    if str(issue.check_id or "") not in registry:
        return f"check_id {issue.check_id or 'missing'} is not a registered enabled check"
    if not _valid_evidence(issue.evidence):
        return "evidence is not a measured value set"
    return None


def assemble_issues(
    candidates: Any,
    config: dict[str, Any] | None = None,
    *,
    stage: str = "qc_checks",
) -> dict[str, Any]:
    """Keep only registered, enabled, measured QCIssue objects.

    Returns ``{"issues": [...plain dicts...], "dropped": [{"reason", "title",
    "check_id"}], "dropped_count": int}``. This is the boundary: the input must be
    ``QCIssue`` objects and the output is plain dicts. Dropping logs
    ``issue_dropped_unregistered`` and never degrades the report.
    """
    registry = registered_checks(config)
    issues: list[dict[str, Any]] = []
    dropped: list[dict[str, Any]] = []
    for candidate in candidates if isinstance(candidates, list) else []:
        reason = qc_issue_drop_reason(candidate, registry)
        if reason is None:
            issues.append(candidate.as_issue())
            continue
        title = str(getattr(candidate, "title", "") or "")
        check_id = str(getattr(candidate, "check_id", "") or "")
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

    W8: when the caller passes no config, the report's own ``optional_checks``
    snapshot is used, so an issue produced under a per-job selection survives a
    later re-validation. An older report without a snapshot keeps the previous
    global-file behaviour.
    """
    data = artifacts if isinstance(artifacts, dict) else {}
    registry = registered_checks(config if config is not None else config_with_snapshot(data))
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
