"""The persist guard: a re-scan must stop writing rows that did not change.

THE DEFECT
  `persist_candidates` skipped a row only when
  ``existing.last_seen_scan_id == scan_id``. `last_seen_scan_id` holds the
  PREVIOUS scan's id, so the condition never held and all 57,582 match rows were
  rewritten on every scan with a fresh `updated_at`. That rewrite is the table
  bloat (74 MB live in a 214 MB file) and it moved
  ``MAX(product_intel_matches.updated_at)``, which is part of `data_version`, so
  every snapshot was invalidated after every scan.

THE GUARD
  The rules still run over every merged candidate, so a changed rule or a
  store-wide ambiguity shift still re-judges an untouched row. Only the WRITE is
  conditional: a row is written when it is new or when the rules left it
  differing from the stored row on a material column. The audit rows are filtered
  to the same write-set, because a settled row that the rules re-reach and
  re-decide to the SAME outcome must not append an audit.

THE CONVERGENCE CASE
  The `edition_match_different_barcode` class is the one that used to grow without
  bound. Its stored evidence carries the edition stamp the rule wrote, so the next
  scan's regenerated candidate (built without that stamp) has a different
  `evidence_hash`. `reconcile_candidate` therefore re-queues the row as pending,
  the rules accept it again and append another audit — every scan, forever. After
  the guard the row is re-judged, re-accepted to identical values, and NOT
  written.

THE FIXTURE'S SHAPE
  A rule-REJECTED row cannot be created by `build_candidate`: a below-threshold or
  hard-conflict pair is not persisted for a new pair at all (`matching.py`
  `build_candidate` returns None). It arises only by RETIREMENT, when a pending
  row's pair disappears from the store. The fixture seeds exactly that, so the
  `below_threshold` class is genuinely exercised rather than faked.
"""

from __future__ import annotations

import copy

import pytest

from product_intel import experiments
from product_intel.matching import generate_candidates
from product_intel.matching_service import MATERIAL_MATCH_COLUMNS, persist_candidates
from tests.product_intel_fake_db import FakeDb

STORE = "s1"

OWN_VARIANTS = [
    # 1. The oscillating class: both valid GTINs, different. The edition rule
    #    accepts it and stamps `with_edition_evidence` onto the stored evidence.
    {
        "id": "own-edition",
        "title": "CeraVe Moisturising Cream 454g",
        "brand_key": "cerave",
        "gtin": "3606000570795",
        "manufacturer_code": None,
        "size_value": 454,
        "size_unit": "g",
        "size_text": "454g",
        "country_edition": "France",
    },
    # 2. An unchanged accepted row: identical name, accepted by the exact-name rule.
    {
        "id": "own-exact",
        "title": "The Ordinary Niacinamide 10% Serum 30ml",
        "brand_key": "theordinary",
        "gtin": None,
        "manufacturer_code": None,
        "size_value": 30,
        "size_unit": "ml",
        "size_text": "30ml",
        "country_edition": None,
    },
    # 3. Another settled accept, so a skipped row can be told from a written one.
    {
        "id": "own-stable",
        "title": "Nivea Soft Cream 100ml",
        "brand_key": "nivea",
        "gtin": None,
        "manufacturer_code": None,
        "size_value": 100,
        "size_unit": "ml",
        "size_text": "100ml",
        "country_edition": None,
    },
    # 4. A person will decide this one after the first scan.
    {
        "id": "own-human",
        "title": "Cetaphil Gentle Skin Cleanser 250ml",
        "brand_key": "cetaphil",
        "gtin": None,
        "manufacturer_code": None,
        "size_value": 250,
        "size_unit": "ml",
        "size_text": "250ml",
        "country_edition": None,
    },
]

OFFERS = [
    {
        "id": "offer-edition",
        "store_id": STORE,
        "title": "CeraVe Moisturising Cream 454g",
        "brand_key": "cerave",
        "gtin": "3606000570801",
        "manufacturer_code": None,
        "size_value": 454,
        "size_unit": "g",
        "size_text": "454g",
        "country_edition": None,
    },
    {
        "id": "offer-exact",
        "store_id": STORE,
        "title": "The Ordinary Niacinamide 10% Serum 30ml",
        "brand_key": "theordinary",
        "gtin": None,
        "manufacturer_code": None,
        "size_value": 30,
        "size_unit": "ml",
        "size_text": "30ml",
        "country_edition": None,
    },
    {
        "id": "offer-stable",
        "store_id": STORE,
        "title": "Nivea Soft Cream 100ml",
        "brand_key": "nivea",
        "gtin": None,
        "manufacturer_code": None,
        "size_value": 100,
        "size_unit": "ml",
        "size_text": "100ml",
        "country_edition": None,
    },
    {
        "id": "offer-human",
        "store_id": STORE,
        "title": "Cetaphil Gentle Skin Cleanser 250ml",
        "brand_key": "cetaphil",
        "gtin": None,
        "manufacturer_code": None,
        "size_value": 250,
        "size_unit": "ml",
        "size_text": "250ml",
        "country_edition": None,
    },
    # NOT in the scan: a bundle against our single bottle, which build_candidate
    # refuses. It exists only to prove no candidate means no row.
    {
        "id": "offer-bundle",
        "store_id": STORE,
        "title": "Cetaphil Gentle Skin Cleanser 250ml Bundle Set",
        "brand_key": "cetaphil",
        "gtin": None,
        "manufacturer_code": None,
        "size_value": 250,
        "size_unit": "ml",
        "size_text": "250ml",
        "country_edition": None,
    },
]

OWN_BY_ID = {row["id"]: row for row in OWN_VARIANTS}
OFFER_BY_ID = {row["id"]: row for row in OFFERS}

# A pending row whose offer the scan no longer contains. `_stale_pending_rows`
# retires it as `rejected / below_threshold` — the only way this code produces a
# rule-rejected row, and therefore the only honest way to fixture one.
SEEDED_RETIRED = {
    "id": "m-retired",
    "own_variant_id": "own-retired",
    "store_id": STORE,
    "offer_id": "offer-retired",
    "state": "pending",
    "confidence": "name_strong",
    "reason": "strong_name",
    "decision_detail": None,
    "system_rule": None,
    "reviewed_by": None,
    "reviewed_at": None,
    "review_note": None,
    "evidence": {"name": {"score": 0.5}, "barcode": {}},
    "evidence_hash": "retired-hash",
    "created_at": "2026-01-01T00:00:00Z",
    "updated_at": "2026-01-01T00:00:00Z",
    "last_seen_scan_id": "scan-old",
}


def _new_db() -> FakeDb:
    return FakeDb(
        {
            "product_intel_matches": [copy.deepcopy(SEEDED_RETIRED)],
            "product_intel_review_decisions": [],
        }
    )


def _snapshot(db: FakeDb) -> dict[str, str]:
    return {
        str(row["offer_id"]): str(row.get("updated_at") or "")
        for row in db.tables["product_intel_matches"]
    }


def _scan(db: FakeDb, scan_id: str) -> list[dict]:
    """One full scan through the REAL path the worker uses."""
    return persist_candidates(
        generate_candidates(OWN_VARIANTS, OFFERS),
        scan_id=scan_id,
        db=db,
        existing_matches=[copy.deepcopy(row) for row in db.tables["product_intel_matches"]],
        own_variants_by_id=OWN_BY_ID,
        offers_by_id=OFFER_BY_ID,
    )


def _confirm_as_a_person(db: FakeDb, offer_id: str = "offer-human") -> None:
    """Apply a human decision the way the review route would (state + audit trail)."""
    row = next(r for r in db.tables["product_intel_matches"] if r["offer_id"] == offer_id)
    row.update(
        {
            "state": "accepted",
            "confidence": "confirmed",
            "reviewed_by": "user-1",
            "reviewed_at": "2026-01-01T00:00:00+00:00",
            "review_note": "a person confirmed this",
        }
    )


# --- convergence ------------------------------------------------------------


@pytest.fixture()
def four_scans():
    """Four identical scans; a person decides one row after the first."""
    db = _new_db()
    history = []
    for index in range(1, 5):
        before = _snapshot(db)
        written = _scan(db, f"scan-{index}")
        after = _snapshot(db)
        history.append(
            {
                "scan": f"scan-{index}",
                "written": len(written),
                "audits": len(db.tables["product_intel_review_decisions"]),
                "moved": sorted(k for k in after if before.get(k) != after[k]),
            }
        )
        if index == 1:
            _confirm_as_a_person(db)
    return db, history


def test_writes_and_audits_converge_to_zero_and_n_is_two(four_scans):
    """Writes and audits are ZERO from scan N onward. Here N = 2."""
    _db, history = four_scans

    # Scan 1 creates the rows and writes the first audit for each rule decision.
    assert history[0]["written"] == 5, history[0]
    assert history[0]["audits"] == 4, history[0]

    # From scan 2 on: no match write, no audit, and no updated_at moved.
    for entry in history[1:]:
        assert entry["written"] == 0, f"{entry['scan']} wrote {entry['written']} rows"
        assert entry["moved"] == [], f"{entry['scan']} moved updated_at on {entry['moved']}"
        assert entry["audits"] == history[0]["audits"], (
            f"{entry['scan']} appended an audit: {entry['audits']}"
        )


def test_the_convergence_table_is_pinned(four_scans):
    """The exact table the task asked for, asserted rather than printed."""
    _db, history = four_scans
    table = [
        (entry["scan"], entry["written"], entry["audits"], bool(entry["moved"]))
        for entry in history
    ]
    # scan, rows written, audits TOTAL, max(updated_at) moved
    assert table == [
        ("scan-1", 5, 4, True),
        ("scan-2", 0, 4, False),
        ("scan-3", 0, 4, False),
        ("scan-4", 0, 4, False),
    ], table


def test_the_edition_row_converges_and_keeps_its_edition_evidence(four_scans):
    """The oscillating class settles WITHOUT losing the stamp the rule wrote."""
    db, _history = four_scans
    row = next(
        r for r in db.tables["product_intel_matches"] if r["offer_id"] == "offer-edition"
    )

    assert row["state"] == "accepted"
    assert row["system_rule"] == "edition_match_different_barcode"
    edition = (row.get("evidence") or {}).get("edition_match")
    assert edition, "the edition stamp was lost"
    assert edition["reason"] == "edition_match_different_barcode"
    assert edition["edition"] == "France"
    assert edition["ours_barcode"] == "3606000570795"
    assert edition["theirs_barcode"] == "3606000570801"


def test_the_edition_row_is_audited_exactly_once(four_scans):
    """Its first audit is written once and never appended again."""
    db, _history = four_scans
    row = next(
        r for r in db.tables["product_intel_matches"] if r["offer_id"] == "offer-edition"
    )
    audits = [
        audit
        for audit in db.tables["product_intel_review_decisions"]
        if str(audit["match_id"]) == str(row["id"])
    ]
    assert len(audits) == 1, f"the edition row has {len(audits)} audits, expected 1"
    assert audits[0]["system_rule"] == "edition_match_different_barcode"
    assert audits[0]["reviewer_kind"] == "system"


def test_the_human_decided_row_is_never_touched(four_scans):
    """A person's decision survives every re-scan, and is never re-audited."""
    db, history = four_scans
    row = next(
        r for r in db.tables["product_intel_matches"] if r["offer_id"] == "offer-human"
    )
    assert row["state"] == "accepted"
    assert row["confidence"] == "confirmed"
    assert row["reviewed_by"] == "user-1"
    assert row["review_note"] == "a person confirmed this"
    # It was not written again after the person decided it.
    assert all("offer-human" not in entry["moved"] for entry in history[1:])


def test_the_seeded_rejected_row_is_retired_once_then_left_alone(four_scans):
    """The `below_threshold` class is written once, then skipped forever."""
    db, history = four_scans
    row = next(
        r for r in db.tables["product_intel_matches"] if r["id"] == "m-retired"
    )
    assert row["state"] == "rejected"
    assert row["decision_detail"] == "below_threshold"
    assert "offer-retired" in history[0]["moved"], "scan 1 must retire it"
    assert all("offer-retired" not in entry["moved"] for entry in history[1:])


def test_an_unchanged_accepted_row_is_not_rewritten(four_scans):
    db, history = four_scans
    row = next(
        r for r in db.tables["product_intel_matches"] if r["offer_id"] == "offer-stable"
    )
    assert row["state"] == "accepted"
    assert all("offer-stable" not in entry["moved"] for entry in history[1:])


# --- the individual cases the task listed -----------------------------------


def test_an_unchanged_pair_is_not_written_and_its_updated_at_is_untouched():
    db = _new_db()
    _scan(db, "scan-1")
    _confirm_as_a_person(db)
    before = _snapshot(db)

    written = _scan(db, "scan-2")
    assert written == [], "an unchanged pair must not be returned as written"
    assert _snapshot(db) == before


def test_a_changed_evidence_hash_is_written_with_a_fresh_updated_at():
    db = _new_db()
    _scan(db, "scan-1")
    _confirm_as_a_person(db)
    # Both writes can fall in one tick of the Windows clock, which made the
    # "it moved" check fail now and then. Age the first write instead.
    for row in db.tables["product_intel_matches"]:
        row["updated_at"] = "2026-01-01T00:00:00+00:00"
    before = _snapshot(db)
    existing = [copy.deepcopy(row) for row in db.tables["product_intel_matches"]]

    # The offer now states a country edition. That changes `evidence.edition` and
    # therefore the evidence hash, while leaving the name decision untouched, so
    # the pair still produces a candidate.
    changed_offer = {**OFFER_BY_ID["offer-stable"], "country_edition": "Germany"}
    written = persist_candidates(
        generate_candidates(OWN_VARIANTS, [changed_offer]),
        scan_id="scan-2",
        db=db,
        existing_matches=existing,
        own_variants_by_id=OWN_BY_ID,
        offers_by_id={"offer-stable": changed_offer},
    )
    assert written, "a changed evidence hash must be written"
    after = _snapshot(db)
    assert after["offer-stable"] != before["offer-stable"], "the changed row must move"
    # A row that did not change in the same scan still did not move.
    assert after["offer-edition"] == before["offer-edition"]


def test_a_new_pair_is_written_with_created_at_and_updated_at():
    db = _new_db()
    written = _scan(db, "scan-1")
    assert len(written) == len(db.tables["product_intel_matches"])
    for row in written:
        assert row.get("created_at"), "a new row needs created_at"
        assert row.get("updated_at"), "a new row needs updated_at"


def test_the_edition_rule_flipping_rewrites_an_untouched_candidate():
    """A rule change must reach a row whose evidence did not move.

    Scan 1 runs with the edition rule OFF, so the differing barcodes keep the pair
    rejected. Scan 2 runs with the rule ON and the identical evidence, so the only
    thing that changed is the rule's answer. The guard must write it.
    """
    db = FakeDb({"product_intel_matches": [], "product_intel_review_decisions": []})

    experiments.set_flags(edition_match_rule=False)
    try:
        _scan(db, "scan-1")
    finally:
        experiments.reset_flags()

    before = next(
        r for r in db.tables["product_intel_matches"] if r["offer_id"] == "offer-edition"
    )
    assert before["state"] == "rejected", "with the edition rule off it is rejected"
    assert before["system_rule"] == "barcode_differs"
    before_hash = before["evidence_hash"]
    audits_before = len(db.tables["product_intel_review_decisions"])

    # Scan 2: the approved defaults are back, which means EDITION_MATCH_RULE=True.
    existing = [copy.deepcopy(r) for r in db.tables["product_intel_matches"]]
    written = persist_candidates(
        generate_candidates(OWN_VARIANTS, OFFERS),
        scan_id="scan-2",
        db=db,
        existing_matches=existing,
        own_variants_by_id=OWN_BY_ID,
        offers_by_id=OFFER_BY_ID,
    )

    assert written, "the rule outcome changed, so the row must be written"
    assert len(db.tables["product_intel_review_decisions"]) > audits_before, (
        "a changed rule decision must be audited"
    )
    after = next(
        r for r in db.tables["product_intel_matches"] if r["offer_id"] == "offer-edition"
    )
    assert after["state"] == "accepted"
    assert after["system_rule"] == "edition_match_different_barcode"
    assert after["evidence_hash"] != before_hash, "the accepted row carries the stamp"


def test_a_store_wide_ambiguity_change_flips_an_untouched_candidate():
    """A second own variant arriving makes the offer ambiguous."""
    db = FakeDb({"product_intel_matches": [], "product_intel_review_decisions": []})
    _scan(db, "scan-1")
    row = next(
        r for r in db.tables["product_intel_matches"] if r["offer_id"] == "offer-exact"
    )
    assert row["state"] == "accepted", "one own variant reaches it, so it is accepted"

    # A different own product that also scores >= 0.86 for the SAME offer. The
    # offer row does not change; only the store's variant set does.
    ambiguous_own = {
        "id": "own-second",
        "title": "The Ordinary Niacinamide 10% Serum 30ml Plus",
        "brand_key": "theordinary",
        "gtin": None,
        "manufacturer_code": None,
        "size_value": 30,
        "size_unit": "ml",
        "size_text": "30ml",
        "country_edition": None,
    }
    existing = [copy.deepcopy(r) for r in db.tables["product_intel_matches"]]
    written = persist_candidates(
        generate_candidates(OWN_VARIANTS + [ambiguous_own], OFFERS),
        scan_id="scan-2",
        db=db,
        existing_matches=existing,
        own_variants_by_id={**OWN_BY_ID, "own-second": ambiguous_own},
        offers_by_id=OFFER_BY_ID,
    )
    assert written, "the ambiguity change must write"
    rows = [
        r for r in db.tables["product_intel_matches"] if r["offer_id"] == "offer-exact"
    ]
    assert len(rows) == 2, "both own variants now hold a row for this offer"
    assert "ambiguous_name" in {r.get("decision_detail") for r in rows}, rows


def test_stale_pending_row_is_still_retired_without_a_sibling_scan():
    """The retirement path is unchanged by the guard."""
    db = _new_db()
    _scan(db, "scan-1")
    retired = next(r for r in db.tables["product_intel_matches"] if r["id"] == "m-retired")
    assert retired["state"] == "rejected"
    assert retired["decision_detail"] == "below_threshold"
    # It was written, so its last_seen_scan_id advanced.
    assert retired["last_seen_scan_id"] == "scan-1"


def test_a_skipped_row_does_not_advance_last_seen_scan_id():
    """The column now means "the last scan that CHANGED this row"."""
    db = _new_db()
    _scan(db, "scan-1")
    _confirm_as_a_person(db)
    # A settled rule row: scan 2 skips it, so its scan id is still scan-1's.
    row = next(
        r for r in db.tables["product_intel_matches"] if r["offer_id"] == "offer-stable"
    )
    assert row["last_seen_scan_id"] == "scan-1"
    _scan(db, "scan-2")
    after = next(
        r for r in db.tables["product_intel_matches"] if r["offer_id"] == "offer-stable"
    )
    assert after["last_seen_scan_id"] == "scan-1", "a skipped row must not be rewritten"


def test_running_the_identical_scan_twice_writes_zero_rows_the_second_time():
    db = _new_db()
    _scan(db, "scan-1")
    _confirm_as_a_person(db)
    audits_after_first = len(db.tables["product_intel_review_decisions"])

    written = _scan(db, "scan-2")
    assert written == []
    assert len(db.tables["product_intel_review_decisions"]) == audits_after_first


# --- invariants -------------------------------------------------------------


def test_the_three_phase_order_still_holds_and_no_audit_is_orphaned():
    """No audit points at a missing match, and every DECIDED-BY-A-RULE write was audited.

    The retirement path (`_stale_pending_rows`) is deliberately excluded: it has
    never written an audit — it stamps `system_rule='stale_candidate'` with no
    decision record, which is pre-existing behaviour this change does not touch.
    """
    db = _new_db()
    _scan(db, "scan-1")
    match_ids = {str(r["id"]) for r in db.tables["product_intel_matches"]}
    for audit in db.tables["product_intel_review_decisions"]:
        assert str(audit["match_id"]) in match_ids, "an audit points at no match"

    audited = {str(a["match_id"]) for a in db.tables["product_intel_review_decisions"]}
    for row in db.tables["product_intel_matches"]:
        if row.get("system_rule") == "stale_candidate":
            continue  # the retirement path, audited by nobody, as before
        if row.get("system_rule") and not row.get("reviewed_by"):
            assert str(row["id"]) in audited, f"{row['id']} decided with no audit"


def test_no_audit_is_written_for_a_row_that_is_not_written():
    """The other direction: an unchanged outcome must not append an audit."""
    db = _new_db()
    _scan(db, "scan-1")
    _confirm_as_a_person(db)
    audits_before = copy.deepcopy(db.tables["product_intel_review_decisions"])

    _scan(db, "scan-2")
    assert db.tables["product_intel_review_decisions"] == audits_before


def test_the_material_column_set_is_the_agreed_one():
    """Pinned so a later change to the guard is a visible decision."""
    assert MATERIAL_MATCH_COLUMNS == (
        "state",
        "confidence",
        "reason",
        "decision_detail",
        "system_rule",
        "review_note",
        "reviewed_by",
        "reviewed_at",
        "evidence_hash",
    )


def test_the_return_shape_is_still_a_list_of_rows():
    """Backward compatible: callers and tests treat the result as a row list."""
    db = _new_db()
    written = _scan(db, "scan-1")
    assert isinstance(written, list)
    assert all(isinstance(row, dict) for row in written)
    assert all("id" in row for row in written)


def test_decisions_match_the_always_write_behaviour():
    """Golden comparison: the same fixture decides identically before/after.

    The guard changes how often a row is WRITTEN, never what it decides. This
    asserts the settled state of every row after one scan, which is what the old
    always-write code produced.
    """
    db = _new_db()
    _scan(db, "scan-1")
    decided = {
        row["offer_id"]: (row["state"], row["confidence"], row.get("decision_detail"))
        for row in db.tables["product_intel_matches"]
    }
    assert decided == {
        "offer-retired": ("rejected", "name_strong", "below_threshold"),
        "offer-edition": ("accepted", "confirmed", "edition_match_different_barcode"),
        "offer-exact": ("accepted", "confirmed", "exact_name"),
        "offer-stable": ("accepted", "confirmed", "exact_name"),
        "offer-human": ("accepted", "confirmed", "exact_name"),
    }
