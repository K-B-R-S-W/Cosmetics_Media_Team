"""
tests/test_prediction_gate.py — Verification of Strict Prediction Gating
Master Spec v1 (§11)
"""
import pytest

from agents.judge import evaluate_qc_report
from intelligence.presenter import PresenterSignature
from intelligence.similarity import NoveltyScoreResult
from prediction.scorer import PerformancePredictor


def test_prediction_gate_locks_on_must_fix():
    video = {"id": "vid-001", "filename": "test.mp4"}
    findings = [
        {"title": "Incorrect price", "severity": "MUST_FIX", "category": "brand"},
        {"title": "Weak hook", "severity": "RECOMMENDED", "category": "content"}
    ]

    report = evaluate_qc_report(video, platform="tiktok", raw_findings=findings)
    assert report["verdict"] == "NEEDS_FIXES"
    assert report["prediction_status"] == "LOCKED_MUST_FIX"
    assert "Resolve 1 Must-Fix issue(s)" in report["prediction_message"]

    # Ensure prediction engine rejects execution when qc_passed is False
    novelty = NoveltyScoreResult(novelty_score=80.0, repetition_risk="LOW")
    presenter = PresenterSignature(cluster_id="c1", is_new_presenter=False)

    with pytest.raises(ValueError, match="unresolved Must-Fix"):
        PerformancePredictor.predict_performance(
            platform="tiktok",
            own_post_views=[10000, 20000, 30000],
            competitor_post_views=[15000, 25000],
            novelty_result=novelty,
            presenter_signature=presenter,
            qc_passed=False
        )


def test_prediction_gate_unlocks_when_must_fix_cleared():
    video = {"id": "vid-002", "filename": "clean_reel.mp4"}
    findings = [
        {"title": "Slight color tint", "severity": "RECOMMENDED", "category": "visual"},
        {"title": "Competitor hashtag opportunity", "severity": "STRATEGIC", "category": "content"}
    ]

    report = evaluate_qc_report(video, platform="instagram", raw_findings=findings)
    assert report["verdict"] == "STRATEGIC_REVIEW"
    assert report["prediction_status"] == "UNLOCKED"


def test_judge_confidence_default_is_none():
    video = {"id": "vid-003", "filename": "conf_test.mp4"}
    findings = [
        {"title": "Issue without confidence", "severity": "RECOMMENDED", "category": "visual"},
        {"title": "Issue with confidence", "severity": "RECOMMENDED", "category": "visual", "confidence": 0.85},
    ]
    report = evaluate_qc_report(video, platform="tiktok", raw_findings=findings)
    assert report["findings"][0]["confidence"] is None
    assert report["findings"][1]["confidence"] == 0.85


def test_brand_default_severity_is_recommended():
    from agents.brand import _normalise_findings
    raw = [
        {"title": "No severity specified"},
        {"title": "Invalid severity", "severity": "UNKNOWN_LEVEL"},
        {"title": "Explicit must_fix", "severity": "must_fix"},
    ]
    normalised = _normalise_findings(raw)
    assert normalised[0]["severity"] == "recommended"
    assert normalised[1]["severity"] == "recommended"
    assert normalised[2]["severity"] == "must_fix"

