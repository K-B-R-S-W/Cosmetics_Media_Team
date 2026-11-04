"""P3.3 B2 (A4): one reconciled CTA verdict, recorded as metadata only.

Pure functions over synthetic artifacts: no Gemini calls, no database.

P5 Part 1 cleanup removed ``apply_cta_severity_guard`` and its three tests
(``test_a_must_fix_missing_cta_finding_is_lowered_when_the_sources_disagree``,
``test_a_must_fix_missing_cta_finding_stays_when_the_sources_agree_it_is_missing``,
``test_the_guard_is_idempotent_and_leaves_other_findings_alone``): the guard was the
one stage that rewrote an approved issue (severity, description, human-check flag,
counts and prediction lock) after the gate had approved it. The verdict is metadata
now, so there is nothing to lower and nothing to re-count.
"""

from __future__ import annotations

from worker.orchestrator import build_cta_verdict


def _artifacts(narrative=None, findings=None) -> dict:
    return {
        "warnings": [],
        "intelligence": {"narrative_features": narrative or {}},
        "findings": {"items": findings or []},
    }


def _missing_cta_finding(severity="MUST_FIX") -> dict:
    return {
        "id": "f-1",
        "title": "Missing Call-to-Action",
        "severity": severity,
        "category": "content",
        "description": "No CTA in the final 3 seconds of the video.",
        "recommendation": "Add the approved CTA text.",
        "evidence": {"status": "unknown"},
        "confidence": None,
    }


def test_sources_that_agree_give_that_verdict_and_their_confidence():
    artifacts = _artifacts(
        narrative={"cta_type": "link_in_bio", "cta_text": "Link in bio", "confidence": 0.9},
        findings=[{
            "id": "f-1",
            "title": "CTA text does not match",
            "severity": "RECOMMENDED",
            "description": "The spoken CTA is 'link in bio', not the approved 'Shop Now'.",
            "confidence": 0.6,
        }],
    )

    verdict = build_cta_verdict(artifacts)

    assert verdict["verdict"] == "present"
    assert verdict["conflict"] is False
    assert verdict["confidence"] == 0.6
    assert [source["polarity"] for source in verdict["sources"]] == ["present", "present"]
    assert verdict["sources"][0]["source"] == "intelligence.narrative_features"


def test_sources_that_disagree_give_unclear_with_the_low_label():
    artifacts = _artifacts(
        narrative={"cta_type": "link_in_bio", "cta_text": "Link in bio", "confidence": 0.9},
        findings=[_missing_cta_finding()],
    )

    verdict = build_cta_verdict(artifacts)

    assert verdict["verdict"] == "unclear"
    assert verdict["conflict"] is True
    assert verdict["confidence"] == "low"
    assert [source["polarity"] for source in verdict["sources"]] == ["present", "missing"]


def test_no_sources_is_unclear_without_a_conflict():
    verdict = build_cta_verdict({"warnings": [], "findings": {"items": []}, "intelligence": {}})

    assert verdict == {"verdict": "unclear", "sources": [], "conflict": False, "confidence": None}


def test_an_evidence_id_is_only_copied_from_real_evidence():
    artifacts = _artifacts(
        findings=[{
            "id": "f-1",
            "title": "Missing CTA text",
            "severity": "RECOMMENDED",
            "description": "No CTA shown.",
            "evidence": {"status": "frame", "frame": {"timestamp_sec": 6.0, "path": "data/frames/x/evidence_6.00.jpg"}},
        }],
    )

    verdict = build_cta_verdict(artifacts)

    assert verdict["sources"][0]["evidence_id"] == "data/frames/x/evidence_6.00.jpg"
    # A narrative-features source has no evidence id, so it stays null.
    narrative_only = build_cta_verdict(
        _artifacts(narrative={"cta_type": "link_in_bio", "cta_text": "Link in bio"})
    )
    assert narrative_only["sources"] == [{
        "source": "intelligence.narrative_features",
        "polarity": "present",
        "evidence_id": None,
    }]


def test_the_cta_verdict_is_metadata_only_and_no_guard_is_left():
    """P5 Part 1 cleanup: nothing may lower an approved issue after the gate."""
    import worker.orchestrator as orchestrator

    assert not hasattr(orchestrator, "apply_cta_severity_guard")
    assert not hasattr(orchestrator, "CTA_SEVERITY_LEVELS")

    # A conflicting verdict is still reported, but it changes no finding.
    findings = {"items": [_missing_cta_finding()], "must_fix_count": 1, "verdict": "NEEDS_FIXES"}
    artifacts = _artifacts(
        narrative={"cta_type": "link_in_bio", "cta_text": "Link in bio", "confidence": 0.8},
        findings=findings["items"],
    )

    verdict = build_cta_verdict(artifacts)

    assert verdict["verdict"] == "unclear"
    assert verdict["conflict"] is True
    assert findings["items"][0] == _missing_cta_finding()
    assert findings["must_fix_count"] == 1
    assert findings["verdict"] == "NEEDS_FIXES"
