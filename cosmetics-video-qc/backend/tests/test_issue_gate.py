"""P5 Part 1 STEP 0b — the issue gate is the only door an issue may come through."""

from __future__ import annotations

import logging

from preprocessor.issue_gate import (
    DROP_WARNING,
    approved_issues,
    assemble_issues,
    count_by_severity,
    is_approved_issue,
    registered_checks,
)


def _candidate(**overrides) -> dict:
    candidate = {
        "source": "qc_check",
        "check_id": "loudness_range",
        "title": "Loudness outside the delivery range",
        "severity": "RECOMMENDED",
        "category": "audio",
        "description": "Integrated loudness is -20.0 LUFS, below the -17 to -11 LUFS range.",
        "timestamp_start": None,
        "timestamp_end": None,
        "evidence": {"status": "measured", "values": {"lufs_integrated": -20.0}},
    }
    candidate.update(overrides)
    return candidate


def test_a_measured_registered_enabled_check_is_kept():
    result = assemble_issues([_candidate()])

    assert result["dropped_count"] == 0
    assert result["issues"] == [_candidate()]


def test_an_agent_finding_is_dropped_with_the_unregistered_warning(caplog):
    agent_finding = {
        "title": "Wrong product shown",
        "severity": "MUST_FIX",
        "category": "brand",
        "agent": "brand",
        "description": "The bottle is a competitor product.",
        "evidence": {"status": "measured", "values": {"product": "x"}},
    }

    with caplog.at_level(logging.WARNING, logger="preprocessor.issue_gate"):
        result = assemble_issues([agent_finding, _candidate()])

    assert [issue["check_id"] for issue in result["issues"]] == ["loudness_range"]
    assert result["dropped_count"] == 1
    assert DROP_WARNING in caplog.text
    assert "source is missing" in result["dropped"][0]["reason"]


def test_intelligence_prediction_and_judge_text_can_never_be_an_issue():
    fakes = [
        {"title": "Hook is weak", "severity": "MUST_FIX", "source": "intelligence",
         "evidence": {"status": "measured", "values": {"hook": 0.2}}},
        {"title": "Views will be low", "severity": "MUST_FIX", "source": "prediction",
         "evidence": {"status": "measured", "values": {"p50": 10}}},
        {"title": "Judge says fix it", "severity": "MUST_FIX", "source": "judge",
         "evidence": {"status": "measured", "values": {"count": 1}}},
        {"title": "Gemini said: missing logo", "severity": "MUST_FIX", "source": "gemini",
         "evidence": {"status": "measured", "values": {"raw": "text"}}},
    ]

    result = assemble_issues(fakes)

    assert result["issues"] == []
    assert result["dropped_count"] == 4


def test_a_check_that_is_not_registered_is_dropped():
    result = assemble_issues([_candidate(check_id="made_up_check")])

    assert result["issues"] == []
    assert "not a registered enabled check" in result["dropped"][0]["reason"]


def test_a_listed_but_disabled_check_is_dropped():
    # copyright_music / price / cta / logo are listed with enabled=false, and so
    # are the three candidate detectors: none of them may raise an issue.
    for check_id in ("copyright_music", "price", "cta", "logo",
                     "duration_limit", "stray_frame", "brightness_flicker", "focus_hunting"):
        result = assemble_issues([_candidate(check_id=check_id)])
        assert result["issues"] == [], check_id


def test_evidence_must_be_a_measured_value_set():
    for evidence in (
        None,
        {},
        {"status": "unknown", "values": {"a": 1}},
        {"status": "measured", "values": {}},
        {"status": "measured"},
        {"status": "measured", "values": "not a dict"},
    ):
        result = assemble_issues([_candidate(evidence=evidence)])
        assert result["issues"] == [], evidence
        assert result["dropped_count"] == 1


def test_only_enabled_checks_are_registered():
    registry = registered_checks()

    assert "loudness_range" in registry
    assert "hard_clipping" in registry
    assert "copyright_music" not in registry
    assert "stray_frame" not in registry


def test_approved_issues_filters_a_saved_report():
    artifacts = {
        "findings": {
            "items": [
                _candidate(),
                {"title": "Missing CTA", "severity": "MUST_FIX", "category": "content"},
            ]
        }
    }

    assert [item["check_id"] for item in approved_issues(artifacts)] == ["loudness_range"]


def test_approved_issues_tolerates_a_missing_or_odd_block():
    assert approved_issues(None) == []
    assert approved_issues({}) == []
    assert approved_issues({"findings": "nonsense"}) == []
    assert approved_issues({"findings": {"items": [None, "x", 3]}}) == []


def test_is_approved_issue_matches_the_gate():
    assert is_approved_issue(_candidate()) is True
    assert is_approved_issue({"title": "x", "severity": "MUST_FIX"}) is False


def test_count_by_severity_counts_only_known_severities():
    counts = count_by_severity([
        _candidate(severity="MUST_FIX"),
        _candidate(severity="RECOMMENDED"),
        _candidate(severity="STRATEGIC"),
        _candidate(severity="nonsense"),
    ])

    assert counts == {"MUST_FIX": 1, "RECOMMENDED": 1, "STRATEGIC": 1}
