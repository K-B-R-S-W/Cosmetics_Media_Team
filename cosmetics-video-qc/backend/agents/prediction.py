"""
agents/prediction.py - v4 Phase 6

Gemini narrative layer for performance predictions (spec §7).
Reads the own-pool summary, competitor-pool summary, timing-fit note,
and (optionally) video QC findings, and generates a cohesive predictive explanation.
"""

import logging
import re
from pathlib import Path

from agents.base import call_gemini

logger = logging.getLogger("agents.prediction")

PROMPT_PATH = Path(__file__).parent.parent / "prompts" / "prediction_narrative_prompt.txt"
_PROMPT_TEMPLATE = PROMPT_PATH.read_text(encoding="utf-8")


def _format_findings_for_prompt(findings: list[dict] | None) -> str:
    if not findings:
        return "None provided (standalone what-if prediction)."
    lines = []
    for f in findings[:6]:  # top findings
        sev = f.get("severity", "info").upper()
        title = f.get("title", "")
        desc = f.get("description", "")
        lines.append(f"- [{sev}] {title}: {desc}")
    return "\n".join(lines) if lines else "No critical findings recorded."


def _build_fallback_narrative(
    content_type: str,
    platform: str,
    own_summary: dict,
    competitor_summary: dict,
    timing_fit: dict,
    forecast: dict | None = None,
) -> str:
    """Deterministic fallback narrative when Gemini is unavailable or exhausted.

    Every number here comes from the structured forecast; nothing is estimated.
    """
    lines = [f"**Prediction summary for {str(content_type or 'other').title()} content on {platform.title()}:**\n"]

    data = forecast if isinstance(forecast, dict) else {}
    if isinstance(data.get("p50"), (int, float)):
        lines.append(
            f"- **Expected views:** median {int(data['p50']):,} "
            f"(range {int(data.get('p25') or 0):,}-{int(data.get('p75') or 0):,})."
        )

    if own_summary.get("sufficient"):
        p25 = own_summary.get("predicted_views_p25", 0)
        p75 = own_summary.get("predicted_views_p75", 0)
        p50_shares = own_summary.get("predicted_shares_p50")
        share_str = f" with ~{p50_shares:,} shares (median)" if p50_shares else ""
        lines.append(
            f"- **Own Account Benchmark:** Typical reach is between {p25:,} and {p75:,} views{share_str} "
            f"(based on {own_summary.get('pool_size', 0)} past posts)."
        )
    else:
        lines.append(f"- **Own Account Benchmark:** {own_summary.get('summary', 'Insufficient data.')}")

    if competitor_summary.get("sufficient"):
        cp25 = competitor_summary.get("predicted_views_p25", 0)
        cp75 = competitor_summary.get("predicted_views_p75", 0)
        top = competitor_summary.get("top_post_views", 0)
        lines.append(
            f"- **Competitor Benchmark:** Competitor posts average {cp25:,}–{cp75:,} views "
            f"(category top: {top:,} views across {competitor_summary.get('pool_size', 0)} posts)."
        )
    else:
        lines.append(f"- **Competitor Benchmark:** {competitor_summary.get('summary', 'Insufficient data.')}")

    timing_note = timing_fit.get("note")
    if timing_note:
        lines.append(f"- **Timing Fit:** {timing_note}")

    return "\n".join(lines)


def _authoritative_facts(
    forecast: dict | None,
    timing_fit: dict,
) -> dict[str, str]:
    """The exact numbers and window the narrative is allowed to mention."""
    data = forecast if isinstance(forecast, dict) else {}
    p25, p50, p75 = data.get("p25"), data.get("p50"), data.get("p75")
    note = str(timing_fit.get("note") or "").strip()
    return {
        "p25": f"{int(p25):,}" if isinstance(p25, (int, float)) else "not available",
        "p50": f"{int(p50):,}" if isinstance(p50, (int, float)) else "not available",
        "p75": f"{int(p75):,}" if isinstance(p75, (int, float)) else "not available",
        # The evaluated window is whatever timing actually measured. If it measured
        # nothing, that is what the narrative must say; it may not invent a slot.
        "timing": note or "no posting window was measurable from real posts",
    }


_INVENTED_NUMBER = re.compile(r"(?<![\w.])(\d{1,3}(?:,\d{3})+|\d{4,})(?![\w.])")
_ALLOWED_ORDINALS = re.compile(r"\b\d+(?:st|nd|rd|th)\b", re.IGNORECASE)


def _narrative_violations(narrative: str, facts: dict[str, str]) -> list[str]:
    """Numbers in the text that the structured forecast did not provide."""
    allowed = {facts.get("p25"), facts.get("p50"), facts.get("p75")}
    allowed |= {value.replace(",", "") for value in allowed if value}
    allowed |= {value.replace(",", "") for value in allowed if value}
    text = _ALLOWED_ORDINALS.sub(" ", narrative)
    bad = []
    for match in _INVENTED_NUMBER.findall(text):
        plain = match.replace(",", "")
        if plain not in allowed and match not in allowed:
            bad.append(match)
    return bad


def _strip_heading(narrative: str) -> str:
    """`###` is raw markdown in a plain paragraph; the panel renders markdown now,
    but a leading heading still reads as noise, so drop a leading '#'s marker."""
    return re.sub(r"^\s*#{1,6}\s*", "", narrative.strip())


def generate_prediction_narrative(
    content_type: str,
    platform: str,
    own_summary: dict,
    competitor_summary: dict,
    timing_fit: dict,
    judge_findings: list[dict] | None = None,
    forecast: dict | None = None,
) -> str:
    """
    Generates a human-readable synthesis of own/competitor statistics,
    scheduling timing window, and QC findings.

    The numbers come from ``forecast`` (P25/P50/P75) and the window from
    ``timing_fit``; the model is told to reuse them verbatim. A deterministic
    post-check rejects a narrative that invents a number, and the fallback (which
    is built from the same facts) is returned instead.
    """
    own_str = own_summary.get("summary", "No baseline data")
    comp_str = competitor_summary.get("summary", "No competitor baseline data")
    facts = _authoritative_facts(forecast, timing_fit)
    qc_str = _format_findings_for_prompt(judge_findings)

    prompt = _PROMPT_TEMPLATE.format(
        content_type=content_type,
        platform=platform,
        own_summary=own_str,
        competitor_summary=comp_str,
        timing_summary=facts["timing"],
        qc_findings=qc_str,
        p25=facts["p25"],
        p50=facts["p50"],
        p75=facts["p75"],
    )

    narrative = ""
    try:
        result = call_gemini(prompt)
        if isinstance(result, dict) and "narrative" in result:
            narrative = str(result["narrative"]).strip()
        elif isinstance(result, str):
            narrative = result.strip()
    except Exception as e:
        logger.warning("Prediction narrative generation failed: %s - using fallback", e)

    if narrative:
        invented = _narrative_violations(narrative, facts)
        if invented:
            logger.warning(
                "Prediction narrative invented numbers %s; using the structured fallback",
                invented[:5],
            )
            narrative = ""
    if narrative:
        return _strip_heading(narrative)

    return _build_fallback_narrative(
        content_type=content_type,
        platform=platform,
        own_summary=own_summary,
        competitor_summary=competitor_summary,
        timing_fit=timing_fit,
        forecast=forecast,
    )
