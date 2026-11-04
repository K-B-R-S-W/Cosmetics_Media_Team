"""
agents/judge.py — the QC judge: the verdict and the counts, nothing else.

P5 ISSUES fix. The judge no longer sees or produces findings: the issues were
already approved at the one trusted boundary (``preprocessor/issue_gate``). It
receives those approved issues and returns ONLY::

    {verdict, must_fix_count, check_count}

Verdict rule:
    must_fix_count > 0  -> NEEDS_FIXES
    check_count > 0     -> STRATEGIC_REVIEW
    else                -> READY

The judge may never rewrite a title, description, severity or evidence, and it
cannot add or drop an issue: the report's issues are the approved issues,
untouched, and the verdict is the only thing the judge decides. There is no
``findings`` key at all, so nothing can come back for anyone to filter.
"""
from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger("agents.judge")

VERDICT_NEEDS_FIXES = "NEEDS_FIXES"
VERDICT_STRATEGIC_REVIEW = "STRATEGIC_REVIEW"
VERDICT_READY = "READY"


def evaluate_qc_report(issues: list[dict[str, Any]] | None) -> dict[str, Any]:
    """Count the approved issues and assign the verdict.

    ``issues`` is the list the issue gate approved (plain dicts). Anything that is
    not a dict is ignored; an unusable shape counts as no issues, which is READY.
    """
    approved = (
        [item for item in issues if isinstance(item, dict)]
        if isinstance(issues, list)
        else []
    )
    if issues is not None and not isinstance(issues, list):
        logger.warning(
            "QC judge got an unusable issues shape (%s); nothing was judged",
            type(issues).__name__,
        )

    check_count = len(approved)
    must_fix_count = sum(
        1 for item in approved if str(item.get("severity") or "").strip().upper() == "MUST_FIX"
    )

    if must_fix_count > 0:
        verdict = VERDICT_NEEDS_FIXES
    elif check_count > 0:
        verdict = VERDICT_STRATEGIC_REVIEW
    else:
        verdict = VERDICT_READY

    return {
        "verdict": verdict,
        "must_fix_count": must_fix_count,
        "check_count": check_count,
    }

