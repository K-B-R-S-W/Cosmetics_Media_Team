"""CHECKPOINT 10 section D: audit writes must be safe.

D.1 proves a DECIDED match can never exist without its audit row. CHECKPOINT 15
changed the write order, because `review_decisions.match_id` is a foreign key and a
new match has no row yet: an audit written first could never satisfy it. The write is
now three phases —

  1. create missing rows as `pending`  (satisfies the foreign key)
  2. write the audit rows
  3. write the decided rows

— and the invariant this test protects is unchanged: whatever state a crash leaves,
there is never a decided match without an audit. A crash in phase 1 leaves nothing
decided; a crash in phase 3 leaves the row `pending` with its audit already written.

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
    """FakeDb that fails only the FINAL (decided) match write.

    The write is three phases now: a pending create, the audit, then the decided
    row. This fake lets the first two succeed and fails the third, which is the exact
    crash this test is about.
    """

    def table(self, name):
        if name == "product_intel_matches":
            return _FailingMatchQuery(self, name)
        return super().table(name)


class _FailingMatchQuery:
    def __init__(self, db, name):
        self._inner = FakeDb.table(db, name)

    def upsert(self, payload, on_conflict=None):
        rows = payload if isinstance(payload, list) else [payload]
        # Only the DECIDED write fails; creating the row as pending is allowed, which
        # is what lets the audit satisfy its foreign key.
        if any(str(row.get("state") or "") != "pending" for row in rows):
            raise RuntimeError("simulated crash before the match update")
        return self._inner.upsert(payload, on_conflict=on_conflict)

    def insert(self, payload):
        rows = payload if isinstance(payload, list) else [payload]
        if any(str(row.get("state") or "") != "pending" for row in rows):
            raise RuntimeError("simulated crash before the match update")
        return self._inner.insert(payload)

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


def test_the_audit_row_is_written_before_the_DECIDED_match():
    """Whatever a crash leaves, a decided match never exists without its audit."""
    db = FailingUpdateDb({"product_intel_matches": [], "product_intel_review_decisions": []})
    try:
        _persist(db)
    except RuntimeError as error:
        assert "simulated crash" in str(error)
    else:  # pragma: no cover - the FakeDb must raise for this test to mean anything
        raise AssertionError("the injected match-update failure did not fire")

    audits = db.tables.get("product_intel_review_decisions", [])
    assert len(audits) == 1, "the audit row must survive a crash before the decided match"
    audit = audits[0]
    assert audit["reviewer_kind"] == "system"
    # The fixture pair has identical names, so the exact-name rule decides it.
    assert audit["system_rule"] == "exact_name"
    assert audit["match_id"]

    # THE INVARIANT: the row the audit points at exists (the foreign key holds) and is
    # still PENDING, so the next run decides it again. It is never a decided match
    # with no audit.
    matches = db.tables.get("product_intel_matches", [])
    assert len(matches) == 1, "the pending row must exist for the audit's foreign key"
    assert matches[0]["id"] == audit["match_id"]
    assert matches[0]["state"] == "pending"
    assert not matches[0].get("system_rule")


def test_a_decided_match_always_has_an_audit():
    """The invariant stated positively, on a clean pass."""
    db = FakeDb({"product_intel_matches": [], "product_intel_review_decisions": []})
    rows = _persist(db)
    audited = {str(audit["match_id"]) for audit in db.tables["product_intel_review_decisions"]}
    for row in rows:
        if row.get("system_rule"):
            assert str(row["id"]) in audited, f"decided match {row['id']} has no audit row"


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
