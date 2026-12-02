from __future__ import annotations

from product_intel.matching import build_candidate
from product_intel.matching_service import apply_review, build_and_persist, persist_candidates
from tests.product_intel_fake_db import FakeDb


def _candidate(offer_id="offer-1"):
    ours = {
        "id": "own-1",
        "title": "CeraVe SA Smoothing Cleanser 473ml",
        "brand_raw": "CeraVe",
        "brand_key": "cerave",
        "size_value": 473,
        "size_unit": "ml",
        "size_text": "473ml",
        "effective_price_lkr": 15950,
        "currency": "LKR",
    }
    theirs = {
        "id": offer_id,
        "store_id": "store-1",
        "title": "CeraVe SA Smoothing Cleanser 473ml",
        "brand_raw": "CeraVe",
        "brand_key": "cerave",
        "size_value": 473,
        "size_unit": "ml",
        "size_text": "473ml",
        "effective_price_lkr": 15000,
        "currency": "LKR",
        "stock_state": "in_stock",
    }
    return build_candidate(ours, theirs)


def test_persist_keeps_a_confirmed_decision_when_evidence_is_unchanged():
    db = FakeDb({"product_intel_matches": [], "product_intel_review_decisions": []})
    candidate = _candidate()
    saved = persist_candidates([candidate], scan_id="scan-1", db=db)
    assert saved[0]["state"] == "pending"

    review = apply_review(
        saved[0]["id"],
        "confirm",
        reviewer_id="user-1",
        note="ok",
        db=db,
    )
    assert review["match"]["state"] == "accepted"

    persist_candidates([candidate], scan_id="scan-2", db=db)
    row = db.tables["product_intel_matches"][0]
    assert row["state"] == "accepted"
    assert row["confidence"] == "confirmed"
    assert row["last_seen_scan_id"] == "scan-2"


def test_every_persisted_match_has_an_id_on_insert():
    db = FakeDb({"product_intel_matches": [], "product_intel_review_decisions": []})
    saved = persist_candidates([_candidate()], scan_id="scan-1", db=db)
    assert saved[0]["id"]
    assert db.tables["product_intel_matches"][0]["id"] == saved[0]["id"]


def test_mixed_insert_and_update_rows_all_carry_an_id():
    db = FakeDb({"product_intel_matches": [], "product_intel_review_decisions": []})
    first = persist_candidates([_candidate("offer-1")], scan_id="scan-1", db=db)
    second_candidate = _candidate("offer-2")
    saved = persist_candidates([_candidate("offer-1"), second_candidate], scan_id="scan-2", db=db)
    ids = [row.get("id") for row in saved]
    assert all(ids)
    assert ids[0] == first[0]["id"]
    assert ids[1] != ids[0]
    stored = {row["offer_id"]: row for row in db.tables["product_intel_matches"]}
    assert set(stored) == {"offer-1", "offer-2"}
    assert all(row.get("id") for row in stored.values())


def _pending_row(offer_id: str) -> dict:
    return {
        "id": f"match-{offer_id}",
        "own_variant_id": "own-1",
        "store_id": "store-1",
        "offer_id": offer_id,
        "state": "pending",
        "confidence": "name_weak",
        "reason": "weak_name",
        "evidence": {"name": {"score": 0.5}},
        "reviewed_by": None,
        "system_undone_at": None,
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-01T00:00:00Z",
    }


def _unchanged_offer() -> dict:
    return {
        "id": "offer-unchanged",
        "store_id": "store-1",
        "external_product_id": "p1",
        "variant_key": "v1",
        "title": "CeraVe SA Smoothing Cleanser 473ml",
        "brand_key": "cerave",
        "brand_raw": "CeraVe",
        "size_value": 473,
        "size_unit": "ml",
        "size_text": "473ml",
        "effective_price_lkr": 15000,
        "currency": "LKR",
        "stock_state": "in_stock",
    }


def test_incremental_matching_never_retires_a_pending_row_it_did_not_evaluate():
    """An offer that still exists but was skipped is not evidence of absence.

    Incremental matching only asks the model about changed offers. A pending row
    for an unchanged offer must stay pending until the run that actually
    evaluates it, or the queue loses a pair nobody re-checked.
    """
    offer = _unchanged_offer()
    pending = _pending_row("offer-unchanged")
    db = FakeDb(
        {
            "product_intel_matches": [pending],
            "product_intel_review_decisions": [],
        }
    )

    build_and_persist(
        [],
        [offer],
        scan_id="scan-2",
        db=db,
        incremental=True,
        # Same stored offer => the hash is unchanged => it is skipped this run.
        stored_offers_for_hash=[offer],
        existing_matches=[dict(pending)],
    )

    row = db.tables["product_intel_matches"][0]
    assert row["state"] == "pending"
    assert row.get("system_rule") is None


def test_incremental_matching_still_retires_a_pending_row_whose_offer_is_gone():
    """The other side of the rule: an offer that no longer exists IS stale."""
    pending = _pending_row("offer-gone")
    db = FakeDb(
        {
            "product_intel_matches": [pending],
            "product_intel_review_decisions": [],
        }
    )

    build_and_persist(
        [],
        [],
        scan_id="scan-2",
        db=db,
        incremental=True,
        existing_matches=[dict(pending)],
    )

    row = db.tables["product_intel_matches"][0]
    assert row["state"] == "rejected"
    assert row["system_rule"] == "stale_candidate"


def test_material_evidence_change_requeues_a_decided_pair():
    db = FakeDb({"product_intel_matches": [], "product_intel_review_decisions": []})
    candidate = _candidate()
    saved = persist_candidates([candidate], scan_id="scan-1", db=db)
    apply_review(saved[0]["id"], "reject", reviewer_id="user-1", db=db)

    changed = dict(candidate)
    changed["evidence_hash"] = "different"
    changed["reason"] = "strong_name"
    persist_candidates([changed], scan_id="scan-2", db=db)
    row = db.tables["product_intel_matches"][0]
    assert row["state"] == "pending"
    assert row["reason"] == "re_review"


def _match_row(offer_id, *, score, state="pending", reviewed_by=None, evidence_hash="h"):
    return {
        "id": f"m-{offer_id}",
        "own_variant_id": "own-1",
        "store_id": "store-1",
        "offer_id": offer_id,
        "state": state,
        "confidence": "name_strong",
        "reason": "strong_name",
        "evidence": {"name": {"score": score}, "barcode": {}},
        "evidence_hash": evidence_hash,
        "reviewed_by": reviewed_by,
    }


def test_a_pending_row_the_scan_no_longer_produces_is_rejected_not_left_queued():
    db = FakeDb(
        {
            "product_intel_matches": [_match_row("offer-gone", score=0.5)],
            "product_intel_review_decisions": [],
        }
    )
    # The scan produces no candidate for offer-gone: it is below the threshold.
    persist_candidates([_candidate("offer-live")], scan_id="scan-2", db=db)
    by_offer = {row["offer_id"]: row for row in db.tables["product_intel_matches"]}
    assert by_offer["offer-gone"]["state"] == "rejected"
    assert by_offer["offer-gone"]["decision_detail"] == "below_threshold"


def test_a_person_decided_row_is_never_retired_by_a_scan():
    db = FakeDb(
        {
            "product_intel_matches": [
                _match_row("offer-gone", score=0.5, state="accepted", reviewed_by="user-1")
            ],
            "product_intel_review_decisions": [],
        }
    )
    persist_candidates([_candidate("offer-live")], scan_id="scan-2", db=db)
    by_offer = {row["offer_id"]: row for row in db.tables["product_intel_matches"]}
    assert by_offer["offer-gone"]["state"] == "accepted"


def test_ambiguity_counts_every_row_in_the_store_not_only_changed_rows():
    """Two own variants at >= 0.86 for one offer must stay pending even when the
    scan only re-wrote one of the two rows."""
    existing = [
        _match_row("offer-1", score=0.95, evidence_hash="h1"),
        {
            **_match_row("offer-1", score=0.95, evidence_hash="h2"),
            "id": "m-second",
            "own_variant_id": "own-2",
        },
    ]
    db = FakeDb({"product_intel_matches": existing, "product_intel_review_decisions": []})
    candidate = _candidate("offer-1")
    candidate["evidence_hash"] = "h1-new"
    # Two DIFFERENT products (different names) that both score highly for one
    # offer: a genuine ambiguity. Two identical names would now be one edition
    # family and confirm by the exact-name rule instead.
    own_variants = {
        "own-1": {
            "id": "own-1",
            "title": "CeraVe SA Smoothing Cleanser 473ml",
            "brand_key": "cerave",
            "size_text": "473ml",
        },
        "own-2": {
            "id": "own-2",
            "title": "CeraVe SA Smoothing Cleanser Hydrating 473ml",
            "brand_key": "cerave",
            "size_text": "473ml",
        },
    }
    offers = {
        "offer-1": {
            "id": "offer-1",
            "store_id": "store-1",
            "title": "CeraVe SA Smoothing Cleanser 473ml",
            "brand_key": "cerave",
            "size_text": "473ml",
        }
    }
    persist_candidates(
        [candidate],
        scan_id="scan-2",
        db=db,
        own_variants_by_id=own_variants,
        offers_by_id=offers,
    )
    updated = next(row for row in db.tables["product_intel_matches"] if row["id"] == "m-offer-1")
    assert updated["state"] == "pending", updated
    assert updated.get("decision_detail") == "ambiguous_name"
