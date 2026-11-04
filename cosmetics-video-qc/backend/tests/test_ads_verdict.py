"""P4.1 A2 STEP 4 — verdict validation, retry, cache and the no-key fallback."""

from __future__ import annotations

import pytest

from intelligence.ads_verdict import (
    AdsVerdict,
    CompetitorVerdict,
    VerdictRejected,
    compact_facts,
    generate_verdict,
    validate_verdict,
)

FACTS = {
    "history_state": "comparison",
    "capture_count": 2,
    "competitors": [
        {"competitor_id": "c1", "name": "Spa Ceylon", "history_state": "comparison",
         "followers": {"instagram": {"latest": 1100, "previous": 1000,
                                     "change_previous": {"absolute": 100, "percent": 10.0}}},
         "ads": {"active": 3, "kept": 3, "new": ["a"], "rotated_out": [], "stopped": [],
                 "avg_days_running_active": 5.0, "longest_running": {"days_running": 9},
                 "platforms": ["facebook"], "variants": 3}},
    ],
    "data_limits": {},
}
PAYLOAD = compact_facts(FACTS)


def _verdict(text="Spa Ceylon has 3 active ads.", summary="3 active ads across the board."):
    return AdsVerdict(
        overall_summary=summary,
        per_competitor=[CompetitorVerdict(competitor_id="c1", verdict=text,
                                          strengths=["9 days running"], risks=[])],
        recommended_actions=["Keep watching"],
    )


def test_the_compact_payload_carries_no_ad_text():
    payload = compact_facts(FACTS)
    assert "Glow serum" not in str(payload)
    assert payload["competitors"][0]["ads"]["active"] == 3
    assert payload["competitors"][0]["followers"]["instagram"]["change_percent"] == 10.0


def test_a_valid_answer_passes():
    validate_verdict(_verdict(), PAYLOAD)


def test_an_unknown_competitor_id_is_rejected():
    bad = AdsVerdict(overall_summary="ok", per_competitor=[
        CompetitorVerdict(competitor_id="zzz", verdict="3 ads"),
    ])
    with pytest.raises(VerdictRejected, match="unknown competitor_id"):
        validate_verdict(bad, PAYLOAD)


def test_a_missing_competitor_id_is_rejected():
    bad = AdsVerdict(overall_summary="ok", per_competitor=[])
    with pytest.raises(VerdictRejected, match="missing competitor_id"):
        validate_verdict(bad, PAYLOAD)


def test_a_number_that_is_not_in_the_facts_is_rejected():
    with pytest.raises(VerdictRejected, match="not in the facts"):
        validate_verdict(_verdict(text="Spa Ceylon grew to 99999 ads"), PAYLOAD)


def test_progress_on_a_baseline_run_is_rejected():
    baseline = dict(PAYLOAD, history_state="baseline")
    with pytest.raises(VerdictRejected, match="baseline"):
        validate_verdict(_verdict(text="Spa Ceylon grew 10%"), baseline)


class _FakeClient:
    """Returns the queued answers in order and records the prompts."""

    model = "nvidia/nemotron-3.5-lightning:free"

    def __init__(self, answers):
        self.answers = list(answers)
        self.prompts = []

    async def ask_json(self, prompt, schema, *, system=None, stage=None):
        self.prompts.append(prompt)
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


def test_a_rejected_answer_is_retried_once_with_the_reason():
    client = _FakeClient([VerdictRejected("number '5' is not in the facts"), _verdict()])
    result = generate_verdict(FACTS, facts_hash_value="h1", db=None, client=client, allow_cache=False)
    assert result["available"] is True
    assert result["attempts"] == 2
    assert "rejected" in client.prompts[1].lower()


def test_a_second_failure_marks_the_ai_unavailable_without_raising():
    client = _FakeClient([VerdictRejected("bad"), VerdictRejected("bad again")])
    result = generate_verdict(FACTS, facts_hash_value="h2", db=None, client=client, allow_cache=False)
    assert result["available"] is False
    assert result["verdict"] is None
    assert result["error"]


def test_a_malformed_json_answer_is_retried_then_dropped():
    from pydantic import ValidationError

    client = _FakeClient([ValidationError.from_exception_data("AdsVerdict", []),
                          ValidationError.from_exception_data("AdsVerdict", [])])
    result = generate_verdict(FACTS, facts_hash_value="h3", db=None, client=client, allow_cache=False)
    assert result["available"] is False
    assert "schema" in (result["error"] or "")


def test_a_missing_key_does_not_break_the_report(monkeypatch):
    from intelligence import openrouter_client

    monkeypatch.setattr(openrouter_client.OpenRouterClient, "ask_json",
                        lambda *a, **k: (_ for _ in ()).throw(openrouter_client.OpenRouterKeyError(
                            "OPENROUTER_API_KEY is not set")))
    result = generate_verdict(FACTS, facts_hash_value="h4", db=None, allow_cache=False)
    assert result["available"] is False
    assert "OPENROUTER_API_KEY" in (result["error"] or "")


class _CacheDb:
    def __init__(self, stored):
        self.stored = stored
        self.calls = 0

    def table(self, name):
        db = self

        class Query:
            def select(self, *a):
                return self

            def eq(self, *a):
                return self

            def limit(self, *a):
                return self

            def execute(self):
                db.calls += 1
                return type("R", (), {"data": db.stored})()

        return Query()


def test_a_cache_hit_makes_no_call():
    db = _CacheDb([{"verdict_json": {"overall_summary": "cached", "per_competitor": [],
                                    "recommended_actions": []},
                   "model": "m"}])
    client = _FakeClient([])
    result = generate_verdict(FACTS, facts_hash_value="h5", db=db, client=client)
    assert result["cached"] is True
    assert result["verdict"]["overall_summary"] == "cached"
    assert client.prompts == []
