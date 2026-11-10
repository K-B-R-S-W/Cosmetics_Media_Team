"""
agents/prediction.py - v4 Phase 6

Gemini narrative layer for performance predictions (spec §7).
Reads the own-pool summary, competitor-pool summary, timing-fit note,
and (optionally) video QC findings, and generates a cohesive predictive explanation.
"""

from pathlib import Path

from agents.base import call_gemini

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
) -> str:
    """Deterministic fallback narrative when Gemini is unavailable or exhausted."""
    lines = [f"**Prediction summary for {str(content_type or 'other').title()} content on {platform.title()}:**\n"]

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


def generate_prediction_narrative(
    content_type: str,
    platform: str,
    own_summary: dict,
    competitor_summary: dict,
    timing_fit: dict,
    judge_findings: list[dict] | None = None,
) -> str:
    """
    Generates a human-readable synthesis of own/competitor statistics,
    scheduling timing window, and QC findings.
    """
    own_str = own_summary.get("summary", "No baseline data")
    comp_str = competitor_summary.get("summary", "No competitor baseline data")
    timing_str = timing_fit.get("note", "Standard timing window")
    qc_str = _format_findings_for_prompt(judge_findings)

    prompt = _PROMPT_TEMPLATE.format(
        content_type=content_type,
        platform=platform,
        own_summary=own_str,
        competitor_summary=comp_str,
        timing_summary=timing_str,
        qc_findings=qc_str,
    )

    try:
        result = call_gemini(prompt)
        if isinstance(result, dict) and "narrative" in result:
            return str(result["narrative"]).strip()
        if isinstance(result, str):
            return result.strip()
    except Exception as e:
        print(f"  [agents.prediction] Narrative generation failed: {e} - using fallback")

    return _build_fallback_narrative(
        content_type=content_type,
        platform=platform,
        own_summary=own_summary,
        competitor_summary=competitor_summary,
        timing_fit=timing_fit,
    )
