"""P4.1 A2 STEP 4 — verdict validation, retry, cache and the no-key fallback."""

from __future__ import annotations

import pytest

from intelligence.ads_verdict import (
    FALLBACK_LABEL,
    VERDICT_MAX_MAX_TOKENS,
    VERDICT_MIN_MAX_TOKENS,
    AdsVerdict,
    CompetitorVerdict,
    VerdictRejected,
    compact_facts,
    fallback_verdict,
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
    assert payload["competitors"][0]["followers"]["instagram"]["change_pct"] == 10.0


FACTS_WITH_GAPS = {
    "history_state": "comparison",
    "capture_count": 2,
    "competitors": [
        {
            "competitor_id": "c1",
            "name": "Spa Ceylon",
            "history_state": "comparison",
            "followers": {
                "instagram": {
                    "latest": 41234.6,
                    "previous": None,
                    "change_previous": {"absolute": 966.4, "percent": 2.44},
                    "likes_total": None,
                    "history": [{"followers": 40268}],
                },
            },
            "ads": {
                "active": 3, "kept": 3, "new": [], "rotated_out": [], "stopped": [],
                "avg_days_running_active": 12.34,
                "longest_running": {"days_running": 16, "ad_id": "ad-1"},
                "platforms": ["facebook"], "variants": None,
            },
            "metric_deltas": {},
        },
        {
            "competitor_id": "c9",
            "name": "Glow Skin",
            "history_state": "comparison",
            "followers": {},
            "ads": {
                "active": 0, "kept": 0, "new": [], "rotated_out": [], "stopped": [],
                "avg_days_running_active": None, "longest_running": None,
                "platforms": [], "variants": None,
            },
            "metric_deltas": {},
        },
    ],
    "data_limits": {},
}


def _all_values(value):
    if isinstance(value, dict):
        for item in value.values():
            yield from _all_values(item)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from _all_values(item)
    else:
        yield value


def test_the_payload_omits_nulls_empty_fields_and_rounds_numbers():
    payload = compact_facts(FACTS_WITH_GAPS)
    competitor = payload["competitors"][0]
    assert competitor["followers"]["instagram"] == {
        "latest": 41235, "change": 966, "change_pct": 2.4,
    }
    assert competitor["ads"] == {
        "active": 3,
        "kept": 3,
        "avg_days_running": 12.3,
        "longest_running_days": 16,
        "platforms": ["facebook"],
    }
    assert "metric_deltas" not in competitor
    assert "history" not in competitor["followers"]["instagram"]
    # No null and no empty container is sent to the model.
    assert all(value is not None and value != "" and value != [] and value != {} for value in _all_values(payload))


def test_a_competitor_with_no_ads_and_no_followers_is_named_once_instead_of_listed():
    payload = compact_facts(FACTS_WITH_GAPS)
    assert [row["competitor_id"] for row in payload["competitors"]] == ["c1"]
    assert "Glow Skin" in payload["skipped_competitors"]
    assert payload["skipped_competitors"].count("Glow Skin") == 1
    assert "no ads and no follower data" in payload["skipped_competitors"]


def test_the_payload_is_much_smaller_than_the_raw_facts():
    raw = len(str(FACTS_WITH_GAPS))
    compact = len(str(compact_facts(FACTS_WITH_GAPS)))
    assert compact < raw


def test_the_fallback_verdict_is_labelled_and_covers_every_competitor():
    fallback = fallback_verdict(FACTS_WITH_GAPS)
    assert fallback["source"] == "rules"
    assert fallback["overall_summary"].startswith(FALLBACK_LABEL)
    assert [row["competitor_id"] for row in fallback["per_competitor"]] == ["c1", "c9"]
    assert len(fallback["recommended_actions"]) <= 5
    for row in fallback["per_competitor"]:
        assert len(row["verdict"].split()) <= 40
        assert len(row["strengths"]) <= 3
        assert len(row["risks"]) <= 3
        for item in row["strengths"] + row["risks"]:
            assert len(item.split()) <= 12
    assert "Spa Ceylon" in fallback["per_competitor"][0]["verdict"]
    assert "3 active ads" in fallback["per_competitor"][0]["verdict"]


def test_a_baseline_fallback_never_claims_progress():
    baseline = dict(FACTS_WITH_GAPS, history_state="baseline")
    fallback = fallback_verdict(baseline)
    lowered = fallback["overall_summary"].lower()
    assert "no change can be shown yet" in lowered
    assert "grew" not in lowered and "increase" not in lowered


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

    model = "gemini-3.7-flash"

    def __init__(self, answers):
        self.answers = list(answers)
        self.prompts = []
        self.max_tokens = 4096
        self.last_result = None

    async def ask_json(self, prompt, schema, *, system=None, stage=None):
        self.prompts.append(prompt)
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


def test_a_clean_answer_is_used_without_a_retry():
    client = _FakeClient([_verdict()])
    result = generate_verdict(FACTS, facts_hash_value="h0", db=None, client=client, allow_cache=False)
    assert result["available"] is True
    assert result["source"] == "ai"
    assert result["attempts"] == 1
    assert result["model"] == "gemini-3.7-flash"
    assert result["verdict"]["overall_summary"] == "3 active ads across the board."


def test_a_rejected_answer_is_retried_once_with_the_reason():
    client = _FakeClient([VerdictRejected("number '5' is not in the facts"), _verdict()])
    result = generate_verdict(FACTS, facts_hash_value="h1", db=None, client=client, allow_cache=False)
    assert result["available"] is True
    assert result["attempts"] == 2
    assert "rejected" in client.prompts[1].lower()


def test_a_second_failure_falls_back_to_the_rules_verdict_without_raising():
    client = _FakeClient([VerdictRejected("bad"), VerdictRejected("bad again")])
    result = generate_verdict(FACTS, facts_hash_value="h2", db=None, client=client, allow_cache=False)
    assert result["available"] is False
    assert result["source"] == "rules"
    assert result["verdict"]["overall_summary"].startswith(FALLBACK_LABEL)
    assert [row["competitor_id"] for row in result["verdict"]["per_competitor"]] == ["c1"]
    assert result["error"]
    # A report is never left without verdict text.
    assert result["verdict"]["overall_summary"]


def test_a_malformed_json_answer_is_retried_then_dropped():
    from pydantic import ValidationError

    client = _FakeClient([ValidationError.from_exception_data("AdsVerdict", []),
                          ValidationError.from_exception_data("AdsVerdict", [])])
    result = generate_verdict(FACTS, facts_hash_value="h3", db=None, client=client, allow_cache=False)
    assert result["available"] is False
    assert "schema" in (result["error"] or "")


def test_a_missing_key_still_returns_the_rules_verdict(monkeypatch):
    from intelligence import gemini_ads_client

    # A dummy key lets the client be created; the call itself then refuses.
    monkeypatch.setattr(
        gemini_ads_client, "resolve_provider_value",
        lambda name, *, aliases=(), default="", force=False: (
            "test-ads-key" if name == gemini_ads_client.KEY_ENV else default
        ),
    )
    monkeypatch.setattr(gemini_ads_client.GeminiAdsClient, "ask_json",
                        lambda *a, **k: (_ for _ in ()).throw(gemini_ads_client.GeminiAdsKeyError(
                            "GEMINI_API_KEY_ADS is not set")))
    result = generate_verdict(FACTS, facts_hash_value="h4", db=None, allow_cache=False)
    assert result["available"] is False
    assert "GEMINI_API_KEY_ADS" in (result["error"] or "")
    assert result["verdict"]["overall_summary"].startswith(FALLBACK_LABEL)


def test_a_client_that_cannot_be_created_returns_the_no_key_fallback(monkeypatch):
    from intelligence import gemini_ads_client

    class _NoKeyClient:
        def __init__(self, *a, **k):
            raise gemini_ads_client.GeminiAdsKeyError("GEMINI_API_KEY_ADS is not set")

    # generate_verdict imports the class inside its own try block, so patching
    # the module attribute is what replaces the constructor it calls.
    monkeypatch.setattr(gemini_ads_client, "GeminiAdsClient", _NoKeyClient)
    result = generate_verdict(FACTS, facts_hash_value="h4b", db=None, allow_cache=False)
    assert result["available"] is False
    assert result["error"] == "GEMINI_API_KEY_ADS is not set"
    assert result["attempts"] == 0
    assert result["verdict"]["overall_summary"].startswith(FALLBACK_LABEL)


class _TruncatingClient:
    """Raises the truncation error a finish_reason=MAX_TOKENS produces, N times."""

    model = "gemini-3.7-flash"

    def __init__(self, failures):
        self.failures = failures
        self.max_tokens = 4096
        self.last_result = None
        self.budgets = []

    async def ask_json(self, prompt, schema, *, system=None, stage=None):
        from intelligence.gemini_ads_client import GeminiAdsEmptyContentError

        self.budgets.append(self.max_tokens)
        if self.failures > 0:
            self.failures -= 1
            # The ads client normalises Gemini MAX_TOKENS to "length" before raising.
            self.last_result = type("R", (), {"finish_reason": "length"})()
            raise GeminiAdsEmptyContentError(
                "Gemini returned empty message content (finish_reason='length')"
            )
        return _verdict()


def test_the_budget_starts_at_16384_and_doubles_on_truncation():
    client = _TruncatingClient(failures=2)
    result = generate_verdict(FACTS, facts_hash_value="h6", db=None, client=client, allow_cache=False)
    assert result["available"] is True
    assert result["source"] == "ai"
    assert client.budgets == [VERDICT_MIN_MAX_TOKENS, 32768, VERDICT_MAX_MAX_TOKENS]
    assert result["max_tokens"] == VERDICT_MAX_MAX_TOKENS
    assert result["attempts"] == 3


def test_truncation_retries_stop_at_40000_and_fall_back():
    client = _TruncatingClient(failures=99)
    result = generate_verdict(FACTS, facts_hash_value="h7", db=None, client=client, allow_cache=False)
    assert result["available"] is False
    assert result["source"] == "rules"
    assert result["verdict"]["overall_summary"].startswith(FALLBACK_LABEL)
    assert max(client.budgets) == VERDICT_MAX_MAX_TOKENS
    assert len(client.budgets) == 3


def test_a_non_truncation_error_is_not_retried_with_a_bigger_budget():
    client = _TruncatingClient(failures=0)
    client.failures = 0

    async def boom(*args, **kwargs):
        raise RuntimeError("HTTP 400: bad request")

    client.ask_json = boom
    result = generate_verdict(FACTS, facts_hash_value="h8", db=None, client=client, allow_cache=False)
    assert result["available"] is False
    assert result["attempts"] == 1
    assert result["max_tokens"] == VERDICT_MIN_MAX_TOKENS


def test_truncated_json_with_finish_reason_length_also_doubles_the_budget():
    """A real run can return a JSON object cut off mid-string at 16384 tokens."""
    from intelligence.gemini_ads_client import GeminiAdsJSONError

    class _CutOffClient:
        model = "gemini-3.7-flash"
        max_tokens = 4096

        def __init__(self):
            self.budgets = []
            self.last_result = None

        async def ask_json(self, prompt, schema, *, system=None, stage=None):
            self.budgets.append(self.max_tokens)
            if len(self.budgets) == 1:
                self.last_result = type("R", (), {"finish_reason": "length"})()
                raise GeminiAdsJSONError("Gemini returned non-JSON content: '{ \"overall_summary\": \"The Sri La")
            self.last_result = type("R", (), {"finish_reason": "stop"})()
            return _verdict()

    client = _CutOffClient()
    result = generate_verdict(FACTS, facts_hash_value="h9", db=None, client=client, allow_cache=False)
    assert result["available"] is True
    assert client.budgets == [VERDICT_MIN_MAX_TOKENS, 32768]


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
