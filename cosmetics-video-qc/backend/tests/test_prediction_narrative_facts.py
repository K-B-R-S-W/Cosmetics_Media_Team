"""RUN 4 / Step 6: the narrative cannot invent numbers or a posting slot.

The report said "~1,840 views" and a Sunday slot while the panel said 1,437 and the
simulator said Thursday. The cause: the narrative was free text generated from
prose summaries, with no link to the structured forecast, and the timing window was
never passed as a constraint.

This pins the fact-bound rewrite: the structured P25/P50/P75 and the measured
window are given to the model, and a deterministic post-check rejects any narrative
containing a number the forecast did not provide.
"""

from __future__ import annotations

from agents import prediction as prediction_mod
from agents.prediction import (
    _build_fallback_narrative,
    _narrative_violations,
    _strip_heading,
    generate_prediction_narrative,
)

FORECAST = {"p25": 1100, "p50": 1437, "p75": 1900}
TIMING = {
    "note": "Timing fit: 78th percentile based on 7 historical posts in this window.",
    "bucket": "Thursday 18:00-19:00",
    "sample_size": 7,
}


def test_a_narrative_using_only_the_forecast_numbers_passes():
    text = "Expect about 1,437 views, with a range of 1,100 to 1,900."
    facts = prediction_mod._authoritative_facts(FORECAST, TIMING)
    assert _narrative_violations(text, facts) == []


def test_an_invented_number_is_detected():
    text = "Expect roughly 1,840 views this week."
    facts = prediction_mod._authoritative_facts(FORECAST, TIMING)
    assert "1,840" in _narrative_violations(text, facts)


def test_the_panel_figure_is_accepted_and_the_invented_one_is_not():
    facts = prediction_mod._authoritative_facts(FORECAST, TIMING)
    assert _narrative_violations("The median is 1,437 views.", facts) == []
    assert _narrative_violations("The median is 2,500 views.", facts) == ["2,500"]


def test_small_counts_and_ordinals_are_not_treated_as_invented():
    facts = prediction_mod._authoritative_facts(FORECAST, TIMING)
    # 2 paragraphs, 78th percentile: neither is a fabricated metric.
    assert _narrative_violations("In 2 short paragraphs, aim for the 78th percentile.", facts) == []


def test_a_heading_marker_is_stripped():
    assert _strip_heading("### Summary\nText") == "Summary\nText"
    assert _strip_heading("##Summary") == "Summary"


def test_an_inventing_narrative_falls_back_to_the_structured_text(monkeypatch):
    monkeypatch.setattr(
        prediction_mod,
        "call_gemini",
        lambda *a, **k: {"narrative": "Expect about 1,840 views on a Sunday slot."},
    )
    text = generate_prediction_narrative(
        content_type="product",
        platform="instagram",
        own_summary={"sufficient": True, "summary": "own", "predicted_views_p25": 1100,
                     "predicted_views_p75": 1900, "pool_size": 12},
        competitor_summary={"sufficient": True, "summary": "comp", "predicted_views_p25": 900,
                            "predicted_views_p75": 2000, "top_post_views": 5000, "pool_size": 20},
        timing_fit=TIMING,
        forecast=FORECAST,
    )
    assert "1,840" not in text
    assert "1,437" in text, "the fallback must state the real median"


def test_a_clean_narrative_is_kept(monkeypatch):
    clean = "### Outlook\nExpect a median of 1,437 views (1,100-1,900)."
    monkeypatch.setattr(prediction_mod, "call_gemini", lambda *a, **k: {"narrative": clean})
    text = generate_prediction_narrative(
        content_type="product",
        platform="instagram",
        own_summary={"sufficient": False, "summary": "own"},
        competitor_summary={"sufficient": False, "summary": "comp"},
        timing_fit=TIMING,
        forecast=FORECAST,
    )
    assert text.startswith("Outlook"), "the leading ### marker must be stripped"
    assert "1,437" in text


def test_the_fallback_uses_the_structured_median():
    text = _build_fallback_narrative(
        content_type="product",
        platform="instagram",
        own_summary={"sufficient": True, "summary": "own", "predicted_views_p25": 1100,
                     "predicted_views_p75": 1900, "pool_size": 12},
        competitor_summary={"sufficient": True, "summary": "comp", "predicted_views_p25": 900,
                            "predicted_views_p75": 2000, "top_post_views": 5000, "pool_size": 20},
        timing_fit=TIMING,
        forecast=FORECAST,
    )
    assert "1,437" in text
    assert "1,100" in text and "1,900" in text


def test_a_missing_forecast_says_not_available_rather_than_a_number():
    facts = prediction_mod._authoritative_facts(None, TIMING)
    assert facts["p25"] == "not available"
    assert facts["p50"] == "not available"


def test_the_prompt_contains_the_authoritative_numbers():
    prompt = prediction_mod._PROMPT_TEMPLATE
    for token in ("{p25}", "{p50}", "{p75}", "P25", "P50", "P75"):
        assert token in prompt
    assert "Never invent" in prompt
    assert "analysis time" in prompt.lower()
