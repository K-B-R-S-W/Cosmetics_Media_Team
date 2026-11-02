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


def test_audio_review_keeps_the_loudness_finding_with_null_segment_times():
    transcript = {"text": "hello", "segments": [{"start": None, "end": None, "text": "hello"}]}

    with patch("agents.audio.call_gemini", return_value={"findings": []}):
        result = review_audio(transcript, _loudness_warning())

    titles = [finding["title"] for finding in result["findings"]]
    assert "Voice drowned by music" in titles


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


def test_judge_wrong_shape_warns_and_judges_nothing():
    report = evaluate_qc_report(
        video={"id": "probe", "filename": "probe.mp4"},
        platform="tiktok",
        raw_findings=MALFORMED,
        classification={},
    )

    assert report["findings"] == []
    assert report["warnings"] == ["judge_response_invalid_shape"]
    assert _is_degrading_warning({"warning_type": report["warnings"][0]}) is True


def test_judge_keeps_an_empty_warning_list_for_a_normal_run():
    report = evaluate_qc_report(
        video={"id": "probe", "filename": "probe.mp4"},
        platform="tiktok",
        raw_findings=[{"title": "probe", "severity": "must_fix", "category": "audio"}],
        classification={},
    )

    assert report["warnings"] == []
    assert report["must_fix_count"] == 1
