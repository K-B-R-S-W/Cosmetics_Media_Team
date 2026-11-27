"""CHECKPOINT 10 section D: audit writes must be safe.

D.1 proves the audit row is written before the match update, so a crash between
the two can only leave an audit for a still-pending row (re-decided next run),
never a decided match with no audit.

D.2 proves a system decision is shown as "System" and never as a person.
"""

from __future__ import annotations

from product_intel import matching_service
from product_intel.auto_rules import SYSTEM_REVIEWER_ID
from product_intel.matching import build_candidate
from tests.product_intel_fake_db import FakeDb

STORE = {"id": "s1", "domain": "kikibeauty.lk", "is_own": False}


def _own(**extra):
    row = {
        "id": "own-1",
        "title": "CeraVe Moisturising Cream 454g",
        "brand_key": "cerave",
        "gtin": "3606000570795",
        "manufacturer_code": None,
        "size_value": 454,
        "size_unit": "g",
        "size_text": "454g",
        "country_edition": None,
    }
    row.update(extra)
    return row


def _offer(**extra):
    row = {
        "id": "offer-1",
        "store_id": "s1",
        "title": "CeraVe Moisturising Cream 454g",
        "brand_key": "cerave",
        "gtin": None,
        "manufacturer_code": None,
        "size_value": 454,
        "size_unit": "g",
        "size_text": "454g",
        "country_edition": None,
    }
    row.update(extra)
    return row


def _candidate():
    candidate = build_candidate(_own(), _offer())
    # Both titles carry a distinct number so ``evidence.numbers`` is not the
    # "none" case, which the current rule wrongly treats as a conflict. That
    # quirk is reported at CHECKPOINT 10 A and is out of scope here: this test
    # is about write ordering and reviewer labelling, not about rule tuning.
    candidate["evidence"]["numbers"] = "equal"
    return candidate


class FailingUpdateDb(FakeDb):
    """FakeDb that fails every match write, simulating a crash mid-write.

    ``upsert_matches_bulk`` writes matches with ``upsert``, so that is the call
    that must fail after the audit insert has already succeeded.
    """

    def table(self, name):
        if name == "product_intel_matches":
            return _FailingMatchQuery(self, name)
        return super().table(name)


class _FailingMatchQuery:
    def __init__(self, db, name):
        self._inner = FakeDb.table(db, name)

    def upsert(self, payload, on_conflict=None):
        raise RuntimeError("simulated crash before the match update")

    def insert(self, payload):
        raise RuntimeError("simulated crash before the match update")

    def update(self, payload):
        raise RuntimeError("simulated crash before the match update")

    def __getattr__(self, item):
        return getattr(self._inner, item)


def _persist(db):
    return matching_service.persist_candidates(
        [_candidate()],
        scan_id="scan-1",
        db=db,
        existing_matches=[],
        own_variants_by_id={"own-1": _own()},
        offers_by_id={"offer-1": _offer()},
    )


def test_the_audit_row_is_written_before_the_match_update():
    """A crash on the match update must still leave the audit row behind."""
    db = FailingUpdateDb({"product_intel_matches": [], "product_intel_review_decisions": []})
    try:
        _persist(db)
    except RuntimeError as error:
        assert "simulated crash" in str(error)
    else:  # pragma: no cover - the FakeDb must raise for this test to mean anything
        raise AssertionError("the injected match-update failure did not fire")

    audits = db.tables.get("product_intel_review_decisions", [])
    assert len(audits) == 1, "the audit row must survive a crash before the match update"
    audit = audits[0]
    assert audit["reviewer_kind"] == "system"
    # The fixture pair has identical names, so the exact-name rule decides it.
    assert audit["system_rule"] == "exact_name"
    assert audit["match_id"]

    # And the match is still pending, so the next run decides it again.
    matches = db.tables.get("product_intel_matches", [])
    assert matches == []


def test_a_successful_pass_writes_one_audit_per_system_decision():
    db = FakeDb({"product_intel_matches": [], "product_intel_review_decisions": []})
    rows = _persist(db)
    audits = db.tables["product_intel_review_decisions"]
    assert len(rows) == 1
    assert len(audits) == 1
    decided = [row for row in rows if row.get("system_rule")]
    assert len(decided) == 1
    assert decided[0]["state"] == "accepted"
    assert decided[0]["confidence"] == "confirmed"
    # A system decision never carries a person's user id.
    assert decided[0].get("reviewed_by") in (None, "")


def test_the_sentinel_reviewer_id_is_the_all_zero_uuid():
    assert SYSTEM_REVIEWER_ID == "00000000-0000-0000-0000-000000000000"


def test_system_decisions_are_labeled_system_and_never_as_a_person():
    """The UI helper must classify a sentinel decision as a rule, not a reviewer."""
    import json
    import shutil
    import subprocess
    from pathlib import Path

    node = shutil.which("node")
    if node is None:  # pragma: no cover - node is present in this environment
        return

    frontend = Path(__file__).resolve().parents[2] / "frontend"
    script = """
import { isSystemDecision } from "./src/lib/productIntel/review.js";
const sentinel = "00000000-0000-0000-0000-000000000000";
const systemRow = { reviewed_by: null, system_rule: "name_confirmed", reviewer_kind: "system" };
const sentinelRow = { reviewed_by: sentinel, system_rule: "name_confirmed" };
const humanRow = { reviewed_by: "4f4f4f4f-1111-2222-3333-444444444444", system_rule: null };
console.log(JSON.stringify({
  systemRow: isSystemDecision(systemRow),
  sentinelRow: isSystemDecision(sentinelRow),
  humanRow: isSystemDecision(humanRow),
}));
"""
    completed = subprocess.run(
        [node, "--input-type=module", "-e", script],
        cwd=frontend,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert completed.returncode == 0, completed.stderr[-800:]
    result = json.loads(completed.stdout.strip().splitlines()[-1])
    assert result["systemRow"] is True
    assert result["sentinelRow"] is True
    assert result["humanRow"] is False


def test_a_system_decision_is_never_counted_as_a_reviewer_confirmation():
    """A sentinel row must count under rule, not under reviewer, in the KPIs."""
    from product_intel.kpi import compute_kpis

    own = [{"id": "own-1", "title": "CeraVe Cream", "brand_key": "cerave"}]
    offers = {"offer-1": {"id": "offer-1", "store_id": "s1", "price_lkr": 1000, "stock_state": "in_stock", "currency": "LKR"}}
    matches = {
        "own-1": [
            {
                "id": "m1",
                "own_variant_id": "own-1",
                "store_id": "s1",
                "offer_id": "offer-1",
                "state": "accepted",
                "confidence": "confirmed",
                "reason": "strong_name",
                # A rule decision stored with the sentinel reviewer id.
                "reviewed_by": SYSTEM_REVIEWER_ID,
                "system_rule": "name_confirmed",
                "evidence": {"edition": {"relation": "same"}},
            }
        ]
    }
    result = compute_kpis(
        own,
        matches,
        offers,
        store_health=[{"store_id": "s1", "has_complete_full_scan": True}],
        store_ids=["s1"],
    )
    verification = result["verification"]
    assert verification["rule"] == 1
    assert verification["reviewer"] == 0, "a sentinel reviewer id is a rule, never a person"
