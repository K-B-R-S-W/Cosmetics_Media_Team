from __future__ import annotations

from product_intel.matching import build_candidate
from product_intel.matching_service import apply_review, persist_candidates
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
