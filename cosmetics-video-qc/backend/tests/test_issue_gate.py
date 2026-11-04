"""P5 Part 1 STEP 0b + P5 ISSUES fix — the issue gate is the only door, and it is
the ONLY place that checks the ``QCIssue`` type.

At the qc_checks boundary the gate takes ``QCIssue`` objects and serializes them to
plain dicts. Everything after that (a saved report, the PDF, a JSON file) holds
plain dicts and is never required to be a ``QCIssue`` again.
"""

from __future__ import annotations

import json
import logging

import pytest

from preprocessor.issue_gate import (
    DROP_WARNING,
    approved_issues,
    assemble_issues,
    count_by_severity,
    is_approved_issue,
    registered_checks,
)
from preprocessor.qc_checks import QC_SOURCE, QCIssue, run_qc_checks


def _candidate(**overrides) -> QCIssue:
    """A measured, registered, enabled check (a real QCIssue, not a dict)."""
    fields = {
        "check_id": "loudness_range",
        "title": "Loudness outside the delivery range",
        "severity": "RECOMMENDED",
        "category": "audio",
        "description": "Integrated loudness is -20.0 LUFS, below the -17 to -11 LUFS range.",
        "timestamp_start": None,
        "timestamp_end": None,
        "evidence": {"status": "measured", "values": {"lufs_integrated": -20.0}},
    }
    fields.update(overrides)
    return QCIssue(**fields)


def _saved_issue(**overrides) -> dict:
    """The plain dict a saved report holds (what the gate serialized)."""
    saved = _candidate(**overrides).as_issue()
    saved.update({key: value for key, value in overrides.items() if key not in saved})
    return saved


def _real_issues() -> list:
    """Real QCIssue objects from run_qc_checks, without decoding a video."""
    artifacts = {
        "warnings": [],
        "audio": {"loudness": {"lufs_integrated": -21.4, "true_peak_dbtp": -1.0}},
        "preprocessor": {"duration_sec": 20.0},
    }
    return run_qc_checks("no-media-needed.mp4", artifacts, [])["candidates"]


def test_a_measured_registered_enabled_check_is_kept_as_a_plain_dict():
    result = assemble_issues([_candidate()])

    assert result["dropped_count"] == 0
    assert result["issues"] == [_candidate().as_issue()]
    # The boundary serializes: the output is a dict, never a QCIssue.
    assert isinstance(result["issues"][0], dict)
    assert not isinstance(result["issues"][0], QCIssue)


def test_a_real_qcissue_from_run_qc_checks_is_accepted():
    candidates = _real_issues()

    assert candidates, "the reused loudness measurement must produce a candidate"
    assert all(isinstance(candidate, QCIssue) for candidate in candidates)

    result = assemble_issues(candidates)

    assert result["dropped_count"] == 0
    assert [issue["check_id"] for issue in result["issues"]] == ["loudness_range"]
    assert all(isinstance(issue, dict) for issue in result["issues"])


def test_a_subclass_of_qcissue_is_dropped(caplog):
    """(a) The gate asks for the EXACT type: a subclass is not trusted."""
    class _SubclassOfQCIssue(QCIssue):
        """Same fields, same values — but not the type run_qc_checks returns."""

    real = _candidate()
    subclass = _SubclassOfQCIssue(
        check_id=real.check_id,
        title=real.title,
        severity=real.severity,
        category=real.category,
        description=real.description,
        evidence=dict(real.evidence),
    )
    assert isinstance(subclass, QCIssue)
    assert type(subclass) is not QCIssue

    with caplog.at_level(logging.WARNING, logger="preprocessor.issue_gate"):
        result = assemble_issues([subclass])

    assert result["issues"] == []
    assert result["dropped_count"] == 1
    assert "QCIssue" in result["dropped"][0]["reason"]
    assert DROP_WARNING in caplog.text


def test_a_qcissue_cannot_be_built_with_another_source():
    """(b) ``source`` is not a field: it is the constant ``as_issue`` writes."""
    with pytest.raises(TypeError):
        QCIssue(
            check_id="loudness_range",
            title="Loudness outside the delivery range",
            severity="RECOMMENDED",
            category="audio",
            description="Integrated loudness is -20.0 LUFS.",
            evidence={"status": "measured", "values": {"lufs_integrated": -20.0}},
            source="agent",
        )

    # A hand-built dict that claims the "agent" provenance never becomes an issue,
    # even with a registered check id and a measured value set.
    hand_built = _candidate().as_issue()
    hand_built["source"] = "agent"

    result = assemble_issues([hand_built])

    assert result["issues"] == []
    assert result["dropped_count"] == 1
    assert approved_issues({"findings": {"items": [hand_built]}}) == []
    assert is_approved_issue(hand_built) is False


def test_every_accepted_issue_is_still_approved_after_a_json_round_trip():
    """(c) The gate's output is what every reader sees, JSON or not.

    The judge counts, the report, the PDF and the history all read through
    ``approved_issues``, so an issue the gate approved must survive a JSON
    round-trip unchanged and in the same order.
    """
    candidates = [
        _candidate(),
        _candidate(check_id="black_frames", severity="MUST_FIX", category="visual",
                   title="Black frames",
                   description="Black frames run from 20.0 s to 21.5 s (1.5 s).",
                   timestamp_start=20.0, timestamp_end=21.5,
                   evidence={"status": "measured", "values": {"seconds": 1.5}}),
        *_real_issues(),
    ]

    gated = assemble_issues(candidates)["issues"]
    assert len(gated) == len(candidates)

    reloaded = json.loads(json.dumps({"findings": {"items": gated}}))

    assert approved_issues(reloaded) == gated
    assert count_by_severity(approved_issues(reloaded)) == count_by_severity(gated)
    assert all(issue["source"] == QC_SOURCE for issue in approved_issues(reloaded))


def test_a_plain_dict_with_the_right_source_is_dropped_at_the_boundary(caplog):
    fake = {
        "source": "qc_check",
        "check_id": "black_frames",
        "title": "Black frames",
        "severity": "MUST_FIX",
        "category": "visual",
        "description": "invented",
        "evidence": {"status": "measured", "values": {"seconds": 1.5}},
    }

    with caplog.at_level(logging.WARNING, logger="preprocessor.issue_gate"):
        result = assemble_issues([fake])

    assert result["issues"] == []
    assert result["dropped_count"] == 1
    assert "QCIssue" in result["dropped"][0]["reason"]
    assert DROP_WARNING in caplog.text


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
    assert "QCIssue" in result["dropped"][0]["reason"]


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
    # are the two remaining candidate detectors: none of them may raise an issue.
    for check_id in ("copyright_music", "price", "cta", "logo",
                     "duration_limit", "stray_frame", "focus_hunting"):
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
    assert "true_peak_headroom" not in registry
    assert "copyright_music" not in registry
    assert "stray_frame" not in registry


def test_approved_issues_filters_a_saved_report():
    artifacts = {
        "findings": {
            "items": [
                _saved_issue(),
                {"title": "Missing CTA", "severity": "MUST_FIX", "category": "content"},
            ]
        }
    }

    assert [item["check_id"] for item in approved_issues(artifacts)] == ["loudness_range"]


def test_a_saved_issue_survives_a_json_round_trip():
    """A JSON-loaded issue is a plain dict and must never need to be a QCIssue."""
    saved = assemble_issues([_candidate()])["issues"]
    reloaded = json.loads(json.dumps({"findings": {"items": saved}}))

    approved = approved_issues(reloaded)

    assert [item["check_id"] for item in approved] == ["loudness_range"]
    assert approved[0]["evidence"]["values"]["lufs_integrated"] == -20.0
    assert is_approved_issue(approved[0]) is True


def test_approved_issues_tolerates_a_missing_or_odd_block():
    assert approved_issues(None) == []
    assert approved_issues({}) == []
    assert approved_issues({"findings": "nonsense"}) == []
    assert approved_issues({"findings": {"items": [None, "x", 3]}}) == []


def test_is_approved_issue_matches_the_gate():
    assert is_approved_issue(_saved_issue()) is True
    assert is_approved_issue({"title": "x", "severity": "MUST_FIX"}) is False


def test_count_by_severity_counts_only_known_severities():
    counts = count_by_severity([
        _saved_issue(severity="MUST_FIX"),
        _saved_issue(severity="RECOMMENDED"),
        _saved_issue(severity="STRATEGIC"),
        _saved_issue(severity="nonsense"),
    ])

    assert counts == {"MUST_FIX": 1, "RECOMMENDED": 1, "STRATEGIC": 1}
