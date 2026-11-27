from __future__ import annotations

from product_intel.auto_rules import (
    RULE_BARCODE_DIFFERS,
    RULE_BARCODE_MATCH,
    RULE_BELOW_THRESHOLD,
    RULE_CONFIRM_NAME,
    RULE_HARD_CONFLICT,
    SYSTEM_REVIEWER_ID,
    apply_rules,
    candidate_counts,
    score_bucket,
)
from product_intel.matching import RULE_SCORE


def _own(title="CeraVe Moisturising Cream 454g", **extra):
    """A fuzzy-path row: the offer title differs, so only the score decides."""
    row = {
        "id": "own-1",
        "title": title,
        "brand_key": "cerave",
        "brand_raw": "CeraVe",
        "size_value": 454,
        "size_unit": "g",
        "size_text": "454g",
        "gtin": None,
        "manufacturer_code": None,
    }
    row.update(extra)
    return row


def _offer(title="CeraVe Moisturising Body Cream 454g", **extra):
    row = {
        "id": "offer-1",
        "store_id": "s1",
        "title": title,
        "brand_key": "cerave",
        "brand_raw": "CeraVe",
        "size_value": 454,
        "size_unit": "g",
        "size_text": "454g",
        "gtin": None,
        "manufacturer_code": None,
    }
    row.update(extra)
    return row


def _match(
    *,
    score=0.96,
    ours_gtin=None,
    theirs_gtin=None,
    ours_valid=None,
    theirs_valid=None,
    confidence="name_strong",
    state="pending",
    reason="strong_name",
    store_id="s1",
    numbers="none",
    **extra,
):
    ours_valid = (ours_gtin is not None) if ours_valid is None else ours_valid
    theirs_valid = (theirs_gtin is not None) if theirs_valid is None else theirs_valid
    row = {
        "id": "m1",
        "own_variant_id": "own-1",
        "store_id": store_id,
        "offer_id": "offer-1",
        "state": state,
        "confidence": confidence,
        "reason": reason,
        "evidence": {
            "name": {"score": score, "ours": "ours", "theirs": "theirs"},
            "barcode": {
                "ours": ours_gtin,
                "theirs": theirs_gtin,
                "ours_valid": ours_valid,
                "theirs_valid": theirs_valid,
            },
            "brand": {"ours": "cerave", "theirs": "cerave"},
            "size": {"match": True},
            "edition": {"relation": "not_stated"},
            "numbers": numbers,
        },
    }
    row.update(extra)
    return row


def _unique():
    return {"offer_candidates": {"offer-1": 1}}


def test_rule_threshold_is_a_named_constant_at_086():
    assert RULE_SCORE == 0.86


def test_rule3_boundaries_0859_086_and_10():
    for score, expected in ((0.859, "reject"), (0.86, "accept"), (1.0, "accept")):
        outcome = apply_rules(
            _match(score=score),
            own_variant=_own(),
            offer=_offer(),
            store_candidates=_unique(),
        )
        assert outcome.action == expected, score
    below = apply_rules(
        _match(score=0.859),
        own_variant=_own(),
        offer=_offer(),
        store_candidates=_unique(),
    )
    assert below.detail == "below_threshold"
    assert below.rule == RULE_BELOW_THRESHOLD


def test_rule1_rejects_two_different_valid_gtins_regardless_of_name_score():
    outcome = apply_rules(
        _match(score=1.0, ours_gtin="8901234567890", theirs_gtin="4006381333931"),
        own_variant=_own(),
        offer=_offer(),
        store_candidates=_unique(),
    )
    assert outcome.action == "reject"
    assert outcome.state == "rejected"
    assert outcome.reason == "barcode_conflict"
    assert outcome.rule == RULE_BARCODE_DIFFERS


def test_rule2_equal_valid_gtins_are_accepted_or_left_alone():
    fresh = apply_rules(
        _match(
            confidence="barcode_verified",
            state="pending",
            reason="barcode",
            ours_gtin="8901234567890",
            theirs_gtin="8901234567890",
        ),
        own_variant=_own(),
        offer=_offer(),
        store_candidates=_unique(),
    )
    assert fresh.action == "accept"
    assert fresh.state == "accepted"
    assert fresh.confidence == "barcode_verified"
    assert fresh.rule == RULE_BARCODE_MATCH

    settled = apply_rules(
        _match(
            confidence="barcode_verified",
            state="accepted",
            reason="barcode",
            ours_gtin="8901234567890",
            theirs_gtin="8901234567890",
            system_rule=RULE_BARCODE_MATCH,
        ),
        own_variant=_own(),
        offer=_offer(),
        store_candidates=_unique(),
    )
    assert settled.action == "none"


def test_rule3_confirms_when_at_most_one_side_has_a_gtin_and_all_conditions_hold():
    outcome = apply_rules(
        _match(ours_gtin="8901234567890", theirs_gtin=None),
        own_variant=_own(),
        offer=_offer(),
        store_candidates=_unique(),
    )
    assert outcome.action == "accept"
    assert outcome.state == "accepted"
    assert outcome.confidence == "confirmed"
    assert outcome.detail == "confirmed_by_rule"
    assert outcome.rule == RULE_CONFIRM_NAME


def test_rule3_never_overrides_a_human_decision():
    outcome = apply_rules(
        _match(reviewed_by="4f4f4f4f-0000-0000-0000-000000000000"),
        own_variant=_own(),
        offer=_offer(),
        store_candidates=_unique(),
    )
    assert outcome.action == "none"


def test_rule3_never_overrides_an_undone_system_decision():
    outcome = apply_rules(
        _match(),
        own_variant=_own(),
        offer=_offer(),
        store_candidates=_unique(),
    )
    assert outcome.action == "accept"
    undone = apply_rules(
        _match(system_undone_at="2026-11-26T00:00:00Z"),
        own_variant=_own(),
        offer=_offer(),
        store_candidates=_unique(),
    )
    assert undone.action == "none"


def test_one_offer_mapping_to_several_own_variants_stays_pending():
    ambiguous_offer = {"offer_candidates": {"offer-1": 2}}
    outcome = apply_rules(
        _match(),
        own_variant=_own(),
        offer=_offer(),
        store_candidates=ambiguous_offer,
    )
    assert outcome.action == "pending"
    assert outcome.detail == "ambiguous_name"


def test_several_offers_for_the_same_own_variant_are_allowed():
    """Duplicate competitor listings are normal and must not block a confirm."""
    matches = [
        _match(store_id="s1", offer_id=f"offer-{index}")
        for index in range(1, 4)
    ]
    for match in matches:
        match["id"] = f"m-{match['offer_id']}"
    counts = candidate_counts(matches)
    assert all(count == 1 for count in counts["offer_candidates"].values())
    outcome = apply_rules(
        matches[0],
        own_variant=_own(),
        offer=_offer(),
        store_candidates=counts,
    )
    assert outcome.action == "accept"


def test_uniqueness_never_counts_across_stores():
    """The same own variant in many stores must not look ambiguous in each."""
    matches = [
        _match(store_id=store, offer_id=f"o-{store}")
        for store in ("s1", "s2", "s3")
    ]
    for match in matches:
        match["id"] = f"m-{match['store_id']}"
    counts = candidate_counts(matches)
    for store in ("s1", "s2", "s3"):
        outcome = apply_rules(
            next(match for match in matches if match["store_id"] == store),
            own_variant=_own(),
            offer=_offer(),
            store_candidates=counts,
        )
        assert outcome.action == "accept", store


def test_hard_conflicts_are_rejected_not_queued():
    size_case = apply_rules(
        _match(),
        own_variant=_own(
            "CeraVe Moisturising Cream 454g", size_value=454, size_unit="g", size_text="454g"
        ),
        offer=_offer(
            "CeraVe Moisturising Cream 236g", size_value=236, size_unit="g", size_text="236g"
        ),
        store_candidates=_unique(),
    )
    assert (size_case.action, size_case.detail) == ("reject", "size_conflict")
    assert size_case.rule == RULE_HARD_CONFLICT

    form_case = apply_rules(
        _match(),
        own_variant=_own(
            "CeraVe Hydrating Cleanser 473ml", size_value=473, size_unit="ml", size_text="473ml"
        ),
        offer=_offer(
            "CeraVe Hydrating Lotion 473ml", size_value=473, size_unit="ml", size_text="473ml"
        ),
        store_candidates=_unique(),
    )
    assert (form_case.action, form_case.detail) == ("reject", "form_conflict")

    variant_case = apply_rules(
        _match(),
        own_variant=_own(
            "Keune Tinta Color 60ml",
            size_value=60,
            size_unit="ml",
            size_text="60ml",
            variant_text="shade 10",
        ),
        offer=_offer(
            "Keune Tinta Color 60ml",
            size_value=60,
            size_unit="ml",
            size_text="60ml",
            variant_text="shade 20",
        ),
        store_candidates=_unique(),
    )
    assert (variant_case.action, variant_case.detail) == ("reject", "variant_conflict")

    number_case = apply_rules(
        _match(numbers="differ"),
        own_variant=_own(),
        offer=_offer(),
        store_candidates=_unique(),
    )
    assert (number_case.action, number_case.detail) == ("reject", "number_conflict")

    bundle_case = apply_rules(
        _match(bundle=True),
        own_variant=_own("CeraVe Gift Set 454g"),
        offer=_offer("CeraVe Moisturising Cream 454g"),
        store_candidates=_unique(),
    )
    assert (bundle_case.action, bundle_case.detail) == ("reject", "bundle_conflict")


def test_numbers_none_and_one_sided_are_not_conflicts():
    for numbers in ("none", "one_sided", "equal"):
        outcome = apply_rules(
            _match(numbers=numbers),
            own_variant=_own(),
            offer=_offer(),
            store_candidates=_unique(),
        )
        assert outcome.action == "accept", numbers


def test_country_edition_never_blocks_a_confirmation():
    for relation in ("same", "not_stated", "unverified", "mismatch"):
        match = _match()
        match["evidence"]["edition"] = {"relation": relation}
        outcome = apply_rules(
            match,
            own_variant=_own(country_edition="korea"),
            offer=_offer(country_edition="japan"),
            store_candidates=_unique(),
        )
        assert outcome.action == "accept", relation


def test_a_missing_size_on_one_side_stays_pending_as_size_unknown():
    outcome = apply_rules(
        _match(),
        own_variant={"id": "own-1", "title": "CeraVe Moisturising Cream", "brand_key": "cerave"},
        offer={"id": "offer-1", "store_id": "s1", "title": "CeraVe Moisturising Cream 454g", "brand_key": "cerave"},
        store_candidates=_unique(),
    )
    assert outcome.action == "pending"
    assert outcome.detail == "size_unknown"


def test_a_variant_that_is_only_a_size_is_ignored():
    outcome = apply_rules(
        _match(),
        own_variant=_own(variant_text="454g"),
        offer=_offer(),
        store_candidates=_unique(),
    )
    assert outcome.action == "accept"


def test_repeating_the_rules_on_a_decided_row_changes_nothing():
    settled = _match(
        state="accepted",
        confidence="confirmed",
        reason="confirmed_by_rule",
        system_rule=RULE_CONFIRM_NAME,
    )
    assert apply_rules(settled, own_variant=_own(), offer=_offer(), store_candidates=_unique()).action == "none"

    rejected = _match(
        state="rejected",
        reason="below_threshold",
        system_rule=RULE_BELOW_THRESHOLD,
        score=0.5,
    )
    assert apply_rules(rejected, own_variant=_own(), offer=_offer(), store_candidates=_unique()).action == "none"


def test_system_decisions_have_a_sentinel_reviewer_id_and_never_a_human_one():
    assert SYSTEM_REVIEWER_ID == "00000000-0000-0000-0000-000000000000"


def test_score_buckets_cover_the_report_ranges():
    assert score_bucket(0.9) == "gte_0.86"
    assert score_bucket(0.86) == "gte_0.86"
    assert score_bucket(0.80) == "0.75_0.86"
    assert score_bucket(0.60) == "0.55_0.75"
    assert score_bucket(0.45) == "0.40_0.55"
    assert score_bucket(0.10) == "lt_0.40"
    assert score_bucket(None) == "unknown"


def test_rule_selection_never_reads_a_price():
    """Price is never part of the decision: changing every price changes nothing."""
    base = _match()
    priced = _match()
    base["offer_price"] = 1
    base["own_price"] = 999999
    priced["offer_price"] = 999999
    priced["own_price"] = 1
    assert (
        apply_rules(base, own_variant=_own(), offer=_offer(), store_candidates=_unique()).as_dict()
        == apply_rules(priced, own_variant=_own(), offer=_offer(), store_candidates=_unique()).as_dict()
    )
