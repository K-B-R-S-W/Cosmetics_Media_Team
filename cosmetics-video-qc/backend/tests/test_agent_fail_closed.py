"""P3.3 Part B1: agents must fail closed, never silently and never with invented data.

Every Gemini call here is mocked; no network, database or media is used.
"""

from __future__ import annotations

from unittest.mock import patch

from agents.audio import review_audio
from agents.brand import review_brand
from agents.classifier import classify
from agents.judge import evaluate_qc_report
from agents.narrative_features import extract_narrative_features
from worker.orchestrator import _is_degrading_warning

MALFORMED = {"unexpected_key": "the model answered with a shape we do not use"}


def _loudness_warning() -> dict:
    return {"voice_rms_dbfs": -30.0, "music_rms_dbfs": -12.0, "voice_music_ratio_ok": False}


# --------------------------------------------------------------------------- #
# FIX 1: qc_judge:audio TypeError when the transcriber left segment times null
# --------------------------------------------------------------------------- #
def test_audio_review_keeps_running_when_segment_times_are_null():
    transcript = {
        "text": "hello there",
        "segments": [
            {"start": None, "end": None, "text": "hello"},
            {"start": 1.0, "end": 2.5, "text": "there"},
        ],
    }

    with patch("agents.audio.call_gemini", return_value={"findings": []}) as gemini:
        result = review_audio(transcript, {"voice_music_ratio_ok": True})

    assert result["findings"] == []
    assert result["warnings"] == []
    prompt = gemini.call_args.args[0]
    assert "[? – ?] hello" in prompt
    assert "[1.0s – 2.5s] there" in prompt


def test_audio_review_derives_no_voice_drowned_finding_from_the_old_estimate():
    transcript = {"text": "hello", "segments": [{"start": None, "end": None, "text": "hello"}]}

    with patch("agents.audio.call_gemini", return_value={"findings": []}):
        result = review_audio(transcript, _loudness_warning())

    # The HPSS estimate could not tell clear from buried voices, so nothing is derived from it.
    titles = [finding["title"] for finding in result["findings"]]
    assert "Voice drowned by music" not in titles
    assert result["findings"] == []


# --------------------------------------------------------------------------- #
# FIX 2: a wrong-shape response warns, degrades, and invents nothing
# --------------------------------------------------------------------------- #
def test_audio_wrong_shape_warns_instead_of_returning_silently():
    with patch("agents.audio.call_gemini", return_value=MALFORMED):
        result = review_audio({"text": "hello", "segments": []}, {"voice_music_ratio_ok": True})

    assert result["findings"] == []
    assert result["warnings"] == ["audio_response_invalid_shape"]
    assert _is_degrading_warning({"warning_type": result["warnings"][0]}) is True


def test_brand_wrong_shape_warns_instead_of_returning_silently():
    with patch("agents.brand.call_gemini", return_value=MALFORMED):
        result = review_brand([], "probe transcript", {})

    assert result["findings"] == []
    assert result["warnings"] == ["brand_response_invalid_shape"]
    assert _is_degrading_warning({"warning_type": result["warnings"][0]}) is True


def test_classifier_wrong_shape_keeps_the_default_only_when_flagged():
    with patch("agents.classifier.call_gemini", return_value=MALFORMED):
        result = classify([], "probe transcript")

    assert result["content_type"] == "product"
    assert result["confidence"] is None            # nothing invented
    assert result["needs_manual_review"] is True
    assert result["warnings"] == ["classifier_response_invalid_shape"]
    assert _is_degrading_warning({"warning_type": result["warnings"][0]}) is True


def test_classifier_without_a_confidence_does_not_invent_one():
    with patch("agents.classifier.call_gemini", return_value={"content_type": "trend"}):
        result = classify([], "probe transcript")

    assert result["confidence"] is None
    assert result["needs_manual_review"] is True
    assert result["warnings"] == []


def test_narrative_wrong_shape_warns_and_returns_null_confidence():
    with patch("agents.narrative_features.call_gemini", return_value=MALFORMED):
        result = extract_narrative_features([], "probe transcript")

    assert result["confidence"] is None            # never the invented 0.8
    assert result["warnings"] == ["narrative_response_invalid_shape"]
    assert _is_degrading_warning({"warning_type": result["warnings"][0]}) is True


def test_narrative_without_a_confidence_does_not_invent_one():
    with patch("agents.narrative_features.call_gemini",
               return_value={"hook_pattern": "bold_claim", "cta_type": "link_in_bio"}):
        result = extract_narrative_features([], "probe transcript")

    assert result["hook_pattern"] == "bold_claim"
    assert result["confidence"] is None
    assert result["warnings"] == []


def test_narrative_unwraps_list_of_dict_without_warning(monkeypatch):
    calls = []

    def _fake_call(*args, **kwargs):
        calls.append(kwargs)
        return [{"hook_pattern": "curiosity_gap", "cta_type": "link_in_bio", "confidence": 0.85}]

    monkeypatch.setattr("agents.narrative_features.call_gemini", _fake_call)
    result = extract_narrative_features([], "probe transcript")
    assert len(calls) == 1
    assert result["hook_pattern"] == "curiosity_gap"
    assert result["cta_type"] == "link_in_bio"
    assert result["confidence"] == 0.85
    assert result["warnings"] == []


def test_narrative_retries_once_on_bad_list_and_succeeds(monkeypatch):
    responses = iter([
        ["not-a-dict"],
        {"hook_pattern": "direct_offer", "cta_type": "promo_code", "confidence": 0.72},
    ])
    calls = []

    def _fake_call(*args, **kwargs):
        calls.append(kwargs)
        return next(responses)

    monkeypatch.setattr("agents.narrative_features.call_gemini", _fake_call)
    result = extract_narrative_features([], "probe transcript")
    assert len(calls) == 2
    assert result["hook_pattern"] == "direct_offer"
    assert result["cta_type"] == "promo_code"
    assert result["confidence"] == 0.72
    assert result["warnings"] == []


def test_narrative_two_bad_responses_warn_with_null_confidence(monkeypatch):
    responses = iter([[], {"unrelated": True}])
    calls = []

    def _fake_call(*args, **kwargs):
        calls.append(kwargs)
        return next(responses)

    monkeypatch.setattr("agents.narrative_features.call_gemini", _fake_call)
    result = extract_narrative_features([], "probe transcript")
    assert len(calls) == 2
    assert result["confidence"] is None
    assert result["warnings"] == ["narrative_response_invalid_shape"]


def test_narrative_exception_on_first_call_keeps_fallback(monkeypatch):
    calls = []

    def _fake_call(*args, **kwargs):
        calls.append(kwargs)
        raise RuntimeError("transient network error")

    monkeypatch.setattr("agents.narrative_features.call_gemini", _fake_call)
    result = extract_narrative_features([], "probe transcript")
    assert len(calls) == 1
    assert result["hook_pattern"] == "other"
    assert result["hook_summary"] == "Intro hook"
    assert result["confidence"] == 0.0
    assert result["warnings"] == []


def test_the_judge_returns_only_the_verdict_and_the_counts():
    """P5 ISSUES fix: no findings key at all — the judge cannot return an issue."""
    report = evaluate_qc_report([{"severity": "MUST_FIX"}, {"severity": "RECOMMENDED"}])

    assert set(report) == {"verdict", "must_fix_count", "check_count"}
    assert "findings" not in report
    assert report["verdict"] == "NEEDS_FIXES"
    assert report["must_fix_count"] == 1
    assert report["check_count"] == 2


def test_the_judge_never_crashes_on_an_unusable_shape():
    report = evaluate_qc_report(MALFORMED)

    assert report == {"verdict": "READY", "must_fix_count": 0, "check_count": 0}


def test_the_judge_keeps_an_empty_list_ready():
    report = evaluate_qc_report([])

    assert report == {"verdict": "READY", "must_fix_count": 0, "check_count": 0}
