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
    findings = [
        {"title": "Incorrect price", "severity": "MUST_FIX", "category": "brand"},
        {"title": "Weak hook", "severity": "RECOMMENDED", "category": "content"}
    ]

    # P5 ISSUES fix: the judge takes the approved issues and returns the verdict
    # and the counts only; the prediction gate itself lives in the predictor.
    report = evaluate_qc_report(findings)
    assert report["verdict"] == "NEEDS_FIXES"
    assert report["must_fix_count"] == 1
    assert report["check_count"] == 2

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
    findings = [
        {"title": "Slight color tint", "severity": "RECOMMENDED", "category": "visual"},
        {"title": "Competitor hashtag opportunity", "severity": "STRATEGIC", "category": "content"}
    ]

    report = evaluate_qc_report(findings)
    assert report["verdict"] == "STRATEGIC_REVIEW"
    assert report["must_fix_count"] == 0
    assert report["check_count"] == 2


def test_the_judge_counts_only_must_fix_as_a_fix():
    report = evaluate_qc_report([
        {"title": "Try a trend", "severity": "STRATEGIC"},
        {"title": "No severity", "severity": None},
    ])

    assert report == {"verdict": "STRATEGIC_REVIEW", "must_fix_count": 0, "check_count": 2}
    assert "findings" not in report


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

