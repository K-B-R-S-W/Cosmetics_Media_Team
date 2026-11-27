from __future__ import annotations

from product_intel.auto_rules import (
    RULE_BARCODE_DIFFERS,
    RULE_CONFIRM_NAME,
    SYSTEM_REVIEWER_ID,
    apply_rules,
    candidate_counts,
    score_bucket,
)
from product_intel.matching import RULE_SCORE


def _own(title="CeraVe Moisturising Cream 454g", **extra):
    row = {"id": "own-1", "title": title, "brand_key": "cerave", "gtin": None, "manufacturer_code": None}
    row.update(extra)
    return row


def _offer(title="CeraVe Moisturising Cream 454g", **extra):
    row = {"id": "offer-1", "title": title, "brand_key": "cerave", "gtin": None, "manufacturer_code": None}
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
        },
    }
    row.update(extra)
    return row


def _unique():
    return {
        "offer_candidates": {"offer-1": 1},
        "variant_candidates": {"s1:own-1": 1},
    }


def test_rule_threshold_is_a_named_constant_at_086():
    assert RULE_SCORE == 0.86


def test_rule3_boundaries_0859_086_and_10():
    for score, expected in ((0.859, "pending"), (0.86, "accept"), (1.0, "accept")):
        outcome = apply_rules(
            _match(score=score),
            own_variant=_own(),
            offer=_offer(),
            store_candidates=_unique(),
        )
        assert outcome.action == expected, score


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


def test_rule2_leaves_equal_valid_gtins_at_barcode_verified():
    outcome = apply_rules(
        _match(
            confidence="barcode_verified",
            state="accepted",
            reason="barcode",
            ours_gtin="8901234567890",
            theirs_gtin="8901234567890",
        ),
        own_variant=_own(),
        offer=_offer(),
        store_candidates=_unique(),
    )
    assert outcome.action == "none"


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


def test_rule3_requires_a_unique_candidate_inside_the_store():
    ambiguous_offer = {"offer_candidates": {"offer-1": 2}, "variant_candidates": {"s1:own-1": 1}}
    outcome = apply_rules(
        _match(),
        own_variant=_own(),
        offer=_offer(),
        store_candidates=ambiguous_offer,
    )
    assert outcome.action == "pending"
    assert outcome.reason == "ambiguous_name"

    ambiguous_variant = {"offer_candidates": {"offer-1": 1}, "variant_candidates": {"s1:own-1": 2}}
    outcome = apply_rules(
        _match(),
        own_variant=_own(),
        offer=_offer(),
        store_candidates=ambiguous_variant,
    )
    assert outcome.action == "pending"


def test_uniqueness_is_counted_per_store_not_across_stores():
    """The same own variant in many stores must not look ambiguous in each."""
    matches = [
        _match(store_id=store, offer_id=f"o-{store}")
        for store in ("s1", "s2", "s3")
    ]
    for match in matches:
        match["id"] = f"m-{match['store_id']}"
    counts = candidate_counts(matches)
    assert counts["variant_candidates"]["s1:own-1"] == 1
    assert counts["variant_candidates"]["s2:own-1"] == 1
    assert counts["variant_candidates"]["s3:own-1"] == 1


def test_rule3_blocks_on_size_variant_form_and_edition_conflicts():
    # Size comes from the two titles, so a size conflict needs different titles.
    size_case = apply_rules(
        _match(),
        own_variant=_own("CeraVe Moisturising Cream 454g"),
        offer=_offer("CeraVe Moisturising Cream 236g"),
        store_candidates=_unique(),
    )
    assert (size_case.action, size_case.reason) == ("pending", "size_not_exact")

    evidence_cases = [
        (_match(evidence_override={"variant": {"ours": "shade 10", "theirs": "shade 20"}}), "variant_conflict"),
        (_match(evidence_override={"edition": {"relation": "mismatch"}}), "edition_mismatch"),
        (_match(evidence_override={"edition": {"relation": "unverified"}}), "edition_unverified"),
        (_match(evidence_override={"edition": {"relation": ""}}), "edition_not_stated"),
        (_match(evidence_override={"brand": {"ours": "cerave", "theirs": "neutrogena"}}), "brand_mismatch"),
    ]
    for match, expected in evidence_cases:
        override = match.pop("evidence_override", None)
        if override:
            match["evidence"].update(override)
        outcome = apply_rules(
            match,
            own_variant=_own(),
            offer=_offer(),
            store_candidates=_unique(),
        )
        assert outcome.action == "pending", expected
        assert outcome.reason == expected, (outcome.reason, expected)


def test_rule3_blocks_a_product_form_conflict_from_the_titles():
    outcome = apply_rules(
        _match(),
        own_variant=_own("CeraVe Hydrating Cleanser 473ml"),
        offer=_offer("CeraVe Hydrating Lotion 473ml"),
        store_candidates=_unique(),
    )
    assert outcome.action == "pending"
    assert outcome.reason == "form_conflict"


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
