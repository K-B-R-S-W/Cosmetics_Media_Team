"""Deterministic prediction narrative (RUN 5b).

There is no LLM narrative any more. The call cost $0.024 and ~16 s and was then
rejected by the post-check whenever the model added a figure of its own (it said
1,843 while the forecast said 1,437), so the fallback was used anyway.

Every number below comes from the structured forecast, and the posting window comes
from the measured timing fit. Nothing is estimated and nothing can be invented, so
there is no post-check to fail.

``generate_prediction_narrative`` keeps its signature so callers do not change.
"""

from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger("agents.prediction")


def _format_findings_for_prompt(findings: list[dict] | None) -> str:
    """Kept for callers/tests that describe findings; no prompt is built now."""
    if not findings:
        return "None provided (standalone what-if prediction)."
    lines = []
    for finding in findings[:6]:
        severity = finding.get("severity", "info").upper()
        title = finding.get("title", "")
        description = finding.get("description", "")
        lines.append(f"- [{severity}] {title}: {description}")
    return "\n".join(lines) if lines else "No critical findings recorded."


def _title_case(value: Any, fallback: str) -> str:
    text = str(value or "").strip()
    return text.title() if text else fallback


def build_prediction_narrative(
    content_type: str,
    platform: str,
    own_summary: dict[str, Any],
    competitor_summary: dict[str, Any],
    timing_fit: dict[str, Any],
    forecast: dict[str, Any] | None = None,
    judge_findings: list[dict] | None = None,
) -> str:
    """The one narrative the report stores, built only from structured facts."""
    own = own_summary if isinstance(own_summary, dict) else {}
    competitor = competitor_summary if isinstance(competitor_summary, dict) else {}
    data = forecast if isinstance(forecast, dict) else {}
    timing = timing_fit if isinstance(timing_fit, dict) else {}

    lines = [
        f"**Prediction summary for {_title_case(content_type, 'other')} content on "
        f"{_title_case(platform, 'unknown platform')}:**\n"
    ]

    p50 = data.get("p50")
    if isinstance(p50, (int, float)):
        p25 = int(data.get("p25") or 0)
        p75 = int(data.get("p75") or 0)
        lines.append(
            f"- **Expected views:** median {int(p50):,} (range {p25:,}-{p75:,})."
        )
    elif own.get("sufficient"):
        lines.append(
            f"- **Own Account Benchmark:** typical reach is between "
            f"{int(own.get('predicted_views_p25') or 0):,} and "
            f"{int(own.get('predicted_views_p75') or 0):,} views "
            f"(based on {own.get('pool_size', 0)} past posts)."
        )
    else:
        lines.append(
            f"- **Own Account Benchmark:** {own.get('summary', 'Insufficient data.')}"
        )

    if competitor.get("sufficient"):
        lines.append(
            f"- **Competitor Benchmark:** Typical competitor post: "
            f"{int(competitor.get('predicted_views_p25') or 0):,}-"
            f"{int(competitor.get('predicted_views_p75') or 0):,} views "
            f"(middle half of {competitor.get('pool_size', 0)} posts); "
            f"best post: {int(competitor.get('top_post_views') or 0):,} views."
        )
    else:
        lines.append(
            f"- **Competitor Benchmark:** {competitor.get('summary', 'Insufficient data.')}"
        )

    note = str(timing.get("note") or "").strip()
    lines.append(f"- **Timing Fit:** {note or 'no measurable posting window yet.'}")

    if judge_findings:
        lines.append(
            f"- **QC signals:** {len(judge_findings)} finding"
            f"{'' if len(judge_findings) == 1 else 's'} recorded; see the Issues section."
        )

    return "\n".join(lines)


def generate_prediction_narrative(
    content_type: str,
    platform: str,
    own_summary: dict[str, Any],
    competitor_summary: dict[str, Any],
    timing_fit: dict[str, Any],
    judge_findings: list[dict] | None = None,
    forecast: dict[str, Any] | None = None,
) -> str:
    """Kept name and signature; returns the deterministic narrative.

    No model is called. ``forecast`` carries P25/P50/P75 when the caller has them;
    without it the own/competitor summaries supply the range.
    """
    return build_prediction_narrative(
        content_type=content_type,
        platform=platform,
        own_summary=own_summary,
        competitor_summary=competitor_summary,
        timing_fit=timing_fit,
        forecast=forecast,
        judge_findings=judge_findings,
    )
