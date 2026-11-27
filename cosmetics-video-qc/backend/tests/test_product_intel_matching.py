from __future__ import annotations

from product_intel.matching import (
    RULE_SCORE,
    accepts_match,
    build_candidate,
    generate_candidates,
    reconcile_candidate,
    size_agreement,
    variant_conflict_for,
)
from product_intel.review import (
    ReviewError,
    build_decision,
    persist_decision,
    re_review,
)
from tests.product_intel_fake_db import FakeDb


def _own(
    variant_id="own-1",
    *,
    title="CeraVe SA Smoothing Cleanser 473ml",
    brand="CeraVe",
    size=473,
    unit="ml",
    variant=None,
    gtin=None,
    code=None,
    edition=None,
    price=15950.0,
    options=None,
):
    row = {
        "id": variant_id,
        "title": title,
        "brand_raw": brand,
        "brand_key": brand.lower(),
        "size_value": size,
        "size_unit": unit,
        "size_text": f"{size}{unit}" if size else "",
        "variant_text": variant,
        "gtin": gtin,
        "manufacturer_code": code,
        "country_edition": edition,
        "effective_price_lkr": price,
        "currency": "LKR",
        "stock_state": "in_stock",
    }
    if options is not None:
        row["options"] = options
    return row


def _offer(
    offer_id="offer-1",
    store_id="store-1",
    *,
    title="CeraVe SA Smoothing Cleanser 473ml",
    brand="CeraVe",
    size=473,
    unit="ml",
    variant=None,
    gtin=None,
    code=None,
    edition=None,
    price=15000.0,
    stock="in_stock",
    currency="LKR",
    observed_at=None,
    options=None,
):
    row = {
        "id": offer_id,
        "store_id": store_id,
        "title": title,
        "brand_raw": brand,
        "brand_key": brand.lower(),
        "size_value": size,
        "size_unit": unit,
        "size_text": f"{size}{unit}" if size else "",
        "variant_text": variant,
        "gtin": gtin,
        "manufacturer_code": code,
        "country_edition": edition,
        "effective_price_lkr": price,
        "currency": currency,
        "stock_state": stock,
        "observed_at": observed_at,
    }
    if options is not None:
        row["options"] = options
    return row


def test_candidate_contains_only_columns_that_exist_on_product_intel_matches():
    candidate = build_candidate(_own(), _offer())
    allowed = {
        "own_variant_id",
        "store_id",
        "offer_id",
        "confidence",
        "state",
        "reason",
        "evidence",
        "evidence_hash",
        "first_seen_scan_id",
        "last_seen_scan_id",
        "reviewed_by",
        "reviewed_at",
        "review_note",
        "decision_detail",
    }
    assert set(candidate) <= allowed
    assert "match_score" not in candidate


def test_equal_valid_barcode_is_accepted_barcode_verified():
    ours = _own(gtin="8901234567890")
    theirs = _offer(gtin="8901234567890")
    candidate = build_candidate(ours, theirs)
    assert candidate["state"] == "accepted"
    assert candidate["confidence"] == "barcode_verified"
    assert accepts_match(candidate) is True


def test_equal_barcode_survives_a_size_mismatch_and_an_unstated_edition():
    """A barcode outranks a title typo and a country edition (A.2)."""
    ours = _own(gtin="8901234567890", size=473)
    theirs = _offer(gtin="8901234567890", size=400)
    candidate = build_candidate(ours, theirs)
    assert candidate["state"] == "accepted"
    assert candidate["confidence"] == "barcode_verified"

    unstated = build_candidate(_own(gtin="8901234567890", edition="korea"), _offer(gtin="8901234567890"))
    assert unstated["state"] == "accepted"
    assert unstated["confidence"] == "barcode_verified"


def test_two_different_valid_barcodes_are_rejected_never_queued():
    ours = _own(gtin="8901234567890")
    theirs = _offer(gtin="4006381333931")
    candidate = build_candidate(ours, theirs)
    assert candidate["state"] == "rejected"
    assert candidate["confidence"] == "barcode_conflict"
    assert candidate["reason"] == "barcode_conflict"
    assert accepts_match(candidate) is False


def test_different_sizes_are_a_hard_conflict_never_a_candidate():
    candidate = build_candidate(_own(size=50), _offer(size=100))
    assert candidate is None


def test_different_brands_are_never_a_candidate():
    assert build_candidate(_own(brand="CeraVe"), _offer(brand="Nivea")) is None


def test_bundle_against_a_single_item_is_never_a_candidate():
    candidate = build_candidate(
        _own(title="CeraVe Gift Set 473ml"),
        _offer(title="CeraVe Cleanser 473ml"),
    )
    assert candidate is None


def test_manufacturer_code_play_is_gone_from_the_final_model():
    """A shared manufacturer code no longer decides anything on its own."""
    candidate = build_candidate(_own(code="MAN-1"), _offer(code="man-1"))
    # The names are identical, so this is a normal strong name candidate.
    assert candidate["confidence"] == "name_strong"
    assert candidate["state"] == "pending"
    assert accepts_match(candidate) is False


def test_strong_name_alone_is_pending_until_a_rule_confirms_it():
    candidate = build_candidate(_own(), _offer())
    assert candidate["confidence"] == "name_strong"
    assert candidate["state"] == "pending"
    assert candidate["reason"] == "strong_name"
    assert accepts_match(candidate) is False


def test_below_threshold_candidates_are_not_persisted_at_all():
    """A.7: new <0.86 pairs are not created; existing rows are rejected later."""
    unrelated = build_candidate(
        _own(title="CeraVe SA Smoothing Cleanser 473ml"),
        _offer(title="CeraVe Night Repair Serum 473ml"),
    )
    assert unrelated is None


def test_medium_and_weak_names_are_not_persisted_and_never_verified():
    medium = build_candidate(
        _own(title="CeraVe SA Smoothing Cleanser 473ml"),
        _offer(title="CeraVe SA Smoothing Wash 473ml"),
    )
    assert medium is None or (
        medium["confidence"] == "name_strong" and accepts_match(medium) is False
    )


def test_country_edition_is_ignored_everywhere():
    same = build_candidate(_own(edition="korea"), _offer(edition="korea"))
    assert same["evidence"]["edition"]["relation"] == "same"
    assert same["reason"] == "strong_name"

    not_stated = build_candidate(_own(), _offer())
    assert not_stated["evidence"]["edition"]["relation"] == "not_stated"

    unverified = build_candidate(_own(edition="korea"), _offer())
    assert unverified["reason"] == "strong_name"
    assert unverified["state"] == "pending"

    mismatch = build_candidate(_own(edition="korea"), _offer(edition="japan"))
    assert mismatch is not None
    assert mismatch["state"] == "pending"
    assert mismatch["reason"] == "strong_name"


def test_six_keune_variants_stay_separate_and_only_match_the_same_colour():
    colours = [
        "6.0 Dark Blonde",
        "7.0 Medium Blonde",
        "8.0 Light Blonde",
        "9.0 Very Light Blonde",
        "10.0 Extra Light Blonde",
        "5.0 Light Brown",
    ]
    own_variants = [
        _own(f"own-{index}", title="Keune Tinta Color 60ml", brand="Keune", size=60, variant=colour)
        for index, colour in enumerate(colours, start=1)
    ]
    offers = [
        _offer(
            f"offer-{index}",
            title="Keune Tinta Color 60ml",
            brand="Keune",
            size=60,
            variant=colour,
        )
        for index, colour in enumerate(colours, start=1)
    ]
    candidates = generate_candidates(own_variants, offers)
    # A shade that disagrees is a hard conflict, so the cross pairs are never
    # created at all (2,500 rows for 50 shades otherwise) and every one of the
    # six offers keeps exactly its own variant.
    assert {candidate["offer_id"] for candidate in candidates} == {offer["id"] for offer in offers}
    for candidate in candidates:
        own_index = candidate["own_variant_id"].rsplit("-", 1)[-1]
        offer_index = candidate["offer_id"].rsplit("-", 1)[-1]
        assert own_index == offer_index
        assert candidate["state"] == "pending"
        assert candidate["confidence"] == "name_strong"


def test_a_different_product_form_is_never_a_candidate():
    candidate = build_candidate(
        _own(title="Cerave Brightening Vitamin C Cleanser 237ml"),
        _offer(title="CeraVe Brightening Vitamin C Lotion 236ml"),
    )
    assert candidate is None


def test_the_same_product_form_can_still_be_strong():
    candidate = build_candidate(
        _own(title="CeraVe Hydrating Cleanser 236ml", size=236),
        _offer(title="Cerave Hydrating Cleanser 236ml", size=236),
    )
    assert candidate["confidence"] == "name_strong"
    assert candidate["state"] == "pending"


def test_a_missing_size_on_one_side_stays_pending_as_size_unknown():
    candidate = build_candidate(
        _own(title="CeraVe Moisturising Cream", size=None, unit=None),
        _offer(title="CeraVe Moisturising Cream 454g", size=454, unit="g"),
    )
    assert candidate["state"] == "pending"
    assert candidate["reason"] == "strong_name"
    assert candidate["decision_detail"] == "size_unknown"
    assert candidate["evidence"]["size"]["match"] is None


def test_barcode_priority_beats_a_weak_title():
    ours = _own(title="Completely Different Name 50ml", brand="BrandA", size=50, gtin="8901234567890")
    theirs = _offer(title="Nothing Alike 50ml", brand="BrandA", size=50, gtin="8901234567890")
    candidate = build_candidate(ours, theirs)
    assert candidate["confidence"] == "barcode_verified"
    assert candidate["state"] == "accepted"


def test_review_confirm_reject_sibling_and_undo_build_the_audit_trail():
    match = build_candidate(_own(), _offer())
    match["id"] = "match-1"
    confirmed = build_decision(match, "confirm", reviewer_id="user-1", note="checked")
    assert confirmed["match_update"]["state"] == "accepted"
    assert confirmed["match_update"]["confidence"] == "confirmed"
    assert confirmed["audit"]["reviewer_id"] == "user-1"
    assert "reviewer_email" not in confirmed["audit"]

    rejected = build_decision(match, "reject", reviewer_id="user-1")
    assert rejected["match_update"]["state"] == "rejected"

    sibling = build_decision(match, "different_variant", reviewer_id="user-1")
    assert sibling["match_update"]["state"] == "sibling"

    undone = build_decision(
        match,
        "undo",
        reviewer_id="user-1",
        previous_state="accepted",
    )
    assert undone["match_update"]["state"] == "accepted"


def test_confirm_is_disabled_on_a_barcode_conflict():
    match = build_candidate(_own(gtin="8901234567890"), _offer(gtin="4006381333931"))
    match["id"] = "match-1"
    try:
        build_decision(match, "confirm", reviewer_id="user-1")
    except ReviewError as exc:
        assert "barcode conflict" in str(exc)
    else:
        raise AssertionError("confirm should be disabled on a barcode conflict")


def test_persist_decision_writes_the_match_and_the_audit_trail():
    db = FakeDb(
        {
            "product_intel_matches": [
                {
                    "id": "match-1",
                    "state": "pending",
                    "confidence": "name_strong",
                    "evidence": {"barcode": {}},
                }
            ],
            "product_intel_review_decisions": [],
        }
    )
    result = persist_decision(
        db.tables["product_intel_matches"][0],
        "confirm",
        reviewer_id="user-1",
        note="ok",
        db=db,
    )
    assert db.tables["product_intel_matches"][0]["state"] == "accepted"
    assert db.tables["product_intel_matches"][0]["confidence"] == "confirmed"
    assert db.tables["product_intel_review_decisions"][0]["reviewer_id"] == "user-1"
    assert result["audit"]["decision"] == "confirm"


def test_re_review_only_after_a_material_evidence_change():
    existing = {"state": "accepted", "evidence_hash": "a"}
    assert re_review(existing, "b") is True
    assert re_review(existing, "a") is False
    assert re_review({"state": "pending", "evidence_hash": "a"}, "b") is False


def test_reconcile_keeps_a_decision_when_evidence_is_unchanged():
    existing = {
        "id": "match-1",
        "state": "rejected",
        "reason": "below_threshold",
        "confidence": "name_weak",
        "evidence_hash": "same",
        "first_seen_scan_id": "scan-1",
    }
    new = {"evidence_hash": "same", "state": "pending", "reason": "strong_name", "confidence": "name_strong"}
    merged = reconcile_candidate(existing, new)
    assert merged["id"] == "match-1"
    assert merged["state"] == "rejected"
    assert merged["first_seen_scan_id"] == "scan-1"


def test_reconcile_requeues_a_decided_pair_when_evidence_changes():
    existing = {
        "id": "match-1",
        "state": "accepted",
        "reason": "barcode",
        "confidence": "barcode_verified",
        "evidence_hash": "old",
    }
    new = {"evidence_hash": "new", "state": "pending", "reason": "strong_name", "confidence": "name_strong"}
    merged = reconcile_candidate(existing, new)
    assert merged["state"] == "pending"
    assert merged["reason"] == "re_review"
    assert merged["confidence"] == "barcode_verified"


def test_rule_score_is_the_named_boundary_at_086():
    assert RULE_SCORE == 0.86


def test_variant_that_is_only_a_size_is_not_a_variant_conflict():
    """CHECKPOINT 10's second bug: `30ml` in the variant field is not a shade."""
    assert variant_conflict_for(_own(), _offer(variant="473ml")) is False
    assert variant_conflict_for(_own(variant="473ml"), _offer()) is False
    assert variant_conflict_for(_own(variant="473 ml"), _offer(variant="473ml")) is False
    assert variant_conflict_for(_own(variant="shade 10"), _offer(variant="shade 20")) is True


def test_numbers_none_is_not_a_conflict_for_size_agreement():
    """CHECKPOINT 10's first bug: two titles without numbers are not different.

    A number-free pair whose names and sizes agree must reach the candidate
    stage instead of being blocked as a number conflict.
    """
    ours = _own(title="CeraVe Moisturising Cream", size=454, unit="g")
    theirs = _offer(title="CeraVe Moisturising Cream", size=454, unit="g")
    candidate = build_candidate(ours, theirs)
    assert candidate["evidence"]["numbers"] == "none"
    assert candidate["state"] == "pending"
    assert candidate["reason"] == "strong_name"

    assert size_agreement(ours, theirs) is True
