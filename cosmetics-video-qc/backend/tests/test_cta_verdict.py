"""P3.3 B2 (A4): one reconciled CTA verdict and the Must-Fix severity guard.

Pure functions over synthetic artifacts: no Gemini calls, no database.
"""

from __future__ import annotations

from worker.orchestrator import apply_cta_severity_guard, build_cta_verdict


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


def test_a_must_fix_missing_cta_finding_is_lowered_when_the_sources_disagree():
    findings = {
        "items": [_missing_cta_finding()],
        "must_fix_count": 1,
        "recommended_count": 0,
        "strategic_count": 0,
        "verdict": "NEEDS_FIXES",
    }
    artifacts = _artifacts(
        narrative={"cta_type": "link_in_bio", "cta_text": "Link in bio", "confidence": 0.8},
        findings=findings["items"],
    )

    verdict = build_cta_verdict(artifacts)
    downgraded = apply_cta_severity_guard(findings, verdict)

    assert downgraded == ["Missing Call-to-Action"]
    finding = findings["items"][0]
    assert finding["severity"] == "RECOMMENDED"
    assert finding["needs_human_check"] is True
    assert "Needs a human check" in finding["description"]
    # The conflict is stated in the finding's own text, with its sources.
    assert "intelligence.narrative_features=present" in finding["description"]
    assert "MUST_FIX to RECOMMENDED" in finding["description"]
    assert findings["must_fix_count"] == 0
    assert findings["recommended_count"] == 1
    assert findings["verdict"] == "STRATEGIC_REVIEW"


def test_a_must_fix_missing_cta_finding_stays_when_the_sources_agree_it_is_missing():
    findings = {"items": [_missing_cta_finding()], "must_fix_count": 1}
    artifacts = _artifacts(
        narrative={"cta_type": "none", "cta_text": "", "confidence": 0.7},
        findings=findings["items"],
    )

    verdict = build_cta_verdict(artifacts)
    downgraded = apply_cta_severity_guard(findings, verdict)

    assert verdict["verdict"] == "missing"
    assert verdict["conflict"] is False
    assert downgraded == []
    assert findings["items"][0]["severity"] == "MUST_FIX"
    assert "needs_human_check" not in findings["items"][0]


def test_the_guard_is_idempotent_and_leaves_other_findings_alone():
    findings = {
        "items": [
            _missing_cta_finding(),
            {"id": "f-2", "title": "Blurry foreground", "severity": "MUST_FIX", "description": "Blur."},
        ],
        "must_fix_count": 2,
    }
    verdict = {"verdict": "unclear", "sources": [], "conflict": True, "confidence": "low"}

    assert apply_cta_severity_guard(findings, verdict) == ["Missing Call-to-Action"]
    assert apply_cta_severity_guard(findings, verdict) == []
    assert findings["items"][0]["severity"] == "RECOMMENDED"
    assert findings["items"][1]["severity"] == "MUST_FIX"
    assert findings["must_fix_count"] == 1
