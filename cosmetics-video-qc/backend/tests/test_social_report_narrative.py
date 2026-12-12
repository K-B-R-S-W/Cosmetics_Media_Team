"""Gemini narrative: words only, every number checked against the facts."""

from __future__ import annotations

from agents import social_report as sr
from export import social_report_data as srd
from tests import social_report_fixtures as fx


def data():
    return srd.build_report_data(month=fx.MONTH, **fx.inputs())


def test_numbers_in_the_facts_pass_and_invented_numbers_fail():
    d = data()
    allowed = sr.allowed_numbers(sr.prompt_facts(d))
    gain = d["platforms"]["facebook"]["followers"]["gain"]
    assert sr.numbers_grounded(f"Facebook grew by {gain:,} this month.", allowed)
    assert not sr.numbers_grounded("Facebook grew by 987,654 this month.", allowed)
    assert not sr.numbers_grounded("Reach doubled to 31,337,001", allowed)


def test_ungrounded_sentences_are_dropped_the_rest_kept():
    d = data()
    gain = d["platforms"]["instagram"]["followers"]["gain"]
    raw = {
        "headline": f"Instagram added {gain:,} followers.",
        "wins": ["Instagram led growth.", "Revenue rose 4,242,424 rupees."],
        "concerns": [], "platform_summaries": [], "post_notes": [], "themes": [],
        "recommendations": [{"action": "Post more reels", "reason": "Reels scored highest."}],
    }
    n, counts = sr.validate_narrative(raw, d)
    assert n["headline"] and n["wins"] == ["Instagram led growth."]
    assert counts["dropped"] == 1


def test_post_notes_only_for_posts_that_are_in_the_report():
    d = data()
    real = d["platforms"]["tiktok"]["top_posts"][0]["id"]
    raw = {"headline": "ok", "wins": [], "concerns": [], "platform_summaries": [], "themes": [],
           "recommendations": [],
           "post_notes": [{"post_id": real, "note": "Posted on a weekday."},
                          {"post_id": "not-a-post", "note": "Invented."}]}
    n, _ = sr.validate_narrative(raw, d)
    assert list(n["post_notes"]) == [str(real)]


def test_a_platform_summary_for_an_untracked_platform_is_dropped():
    own = [c for c in fx.OWN if c["platform"] != "tiktok"]
    d = srd.build_report_data(month=fx.MONTH, **fx.inputs(competitors=own))
    raw = {"headline": "ok", "wins": [], "concerns": [], "post_notes": [], "themes": [], "recommendations": [],
           "platform_summaries": [{"platform": "tiktok", "summary": "TikTok did well."}]}
    n, _ = sr.validate_narrative(raw, d)
    assert n["platform_summaries"] == {}


def test_gemini_failure_never_blocks_the_report():
    def boom(_prompt):
        raise RuntimeError("quota")

    n = sr.generate_narrative(data(), call=boom)
    assert n["status"] == sr.NARRATIVE_UNAVAILABLE and n["headline"] is None and n["reason"]


def test_nothing_usable_after_validation_is_reported_unavailable():
    n = sr.generate_narrative(data(), call=lambda _p: {"headline": "We made 99,999,999 sales"})
    assert n["status"] == sr.NARRATIVE_UNAVAILABLE


def test_prompt_carries_no_fabricated_facts_and_includes_the_real_ones():
    seen = {}

    def capture(prompt):
        seen["prompt"] = prompt
        return {"headline": "Month summary.", "wins": [], "concerns": [], "platform_summaries": [],
                "post_notes": [], "themes": [], "recommendations": []}

    d = data()
    sr.generate_narrative(d, call=capture)
    assert str(d["platforms"]["tiktok"]["followers"]["end"]) in seen["prompt"]
    assert "{facts_json}" not in seen["prompt"]
