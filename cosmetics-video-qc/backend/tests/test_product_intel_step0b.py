"""CHECKPOINT 11B-2 Step 0b: the unit-label redesign, normalisation v2, the
bundle/product-type rule and the barcode-veto analysis helpers.

Nothing in this file changes a live decision: every switch defaults to the
current behaviour and is set explicitly here.
"""

from __future__ import annotations

import pytest

from product_intel import experiments
from product_intel.auto_rules import RULE_HARD_CONFLICT, apply_rules
from product_intel.matching import (
    build_candidate,
    bundle_conflict_for as bundle_conflict_pair,
    exact_name_match,
    size_agreement,
    unit_type_conflict,
)
from product_intel.normalise import (
    bundle_marker,
    canonical_name_v2,
    normalise_v2,
    product_type_set,
    product_type_sets_conflict,
    unit_label_relation,
    valid_gtin,
)


@pytest.fixture(autouse=True)
def _reset_flags():
    experiments.set_flags(
        unit_label_rule="legacy",
        title_normalisation="v1",
        bundle_set_rule=False,
    )
    yield
    experiments.set_flags(
        unit_label_rule="legacy",
        title_normalisation="v1",
        bundle_set_rule=False,
    )


def _row(prefix, title, *, size=None, unit=None, brand="cerave", **extra):
    row = {
        "id": f"{prefix}-1",
        "title": title,
        "brand_key": brand,
        "brand_raw": brand.upper(),
        "size_value": size,
        "size_unit": unit,
        "size_text": f"{size}{unit}" if size else None,
    }
    row.update(extra)
    return row


def _own(title, **extra):
    return _row("own", title, **extra)


def _offer(title, store="s1", **extra):
    row = _row("offer", title, **extra)
    row["store_id"] = store
    return row


# --- 0b.0 unit label rule ---------------------------------------------------

def test_same_number_ml_vs_g_is_label_noise():
    assert unit_label_relation({"value": 227, "unit": "ml"}, {"value": 227, "unit": "g"}) == "label_noise"


def test_within_ten_percent_ml_vs_g_is_label_noise():
    assert unit_label_relation({"value": 14, "unit": "ml"}, {"value": 14.2, "unit": "g"}) == "label_noise"


def test_far_apart_ml_vs_g_is_different():
    assert unit_label_relation({"value": 50, "unit": "ml"}, {"value": 453, "unit": "g"}) == "different"


def test_oz_is_converted_before_comparing():
    assert unit_label_relation({"value": 1.69, "unit": "fl oz"}, {"value": 50, "unit": "ml"}) == "exact"


def test_count_against_amount_is_unknown():
    assert unit_label_relation({"value": 30, "unit": "pcs"}, {"value": 30, "unit": "ml"}) == "unknown"


def test_legacy_mode_still_rejects_a_unit_class_difference():
    ours = _own("Cosrx Advanced Snail 96 Mucin Power Essence", size=100, unit="ml")
    theirs = _offer("Cosrx Advanced Snail 96 Mucin Power Essence", size=100, unit="g")
    assert unit_type_conflict(ours, theirs) is True
    assert size_agreement(ours, theirs) is None


def test_label_noise_mode_passes_compatible_sizes():
    experiments.set_flags(unit_label_rule="label_noise")
    ours = _own("Cosrx Advanced Snail 96 Mucin Power Essence", size=100, unit="ml")
    theirs = _offer("Cosrx Advanced Snail 96 Mucin Power Essence", size=100, unit="g")
    assert unit_type_conflict(ours, theirs) is False
    assert size_agreement(ours, theirs) is True


def test_label_noise_mode_still_rejects_far_apart_sizes():
    experiments.set_flags(unit_label_rule="label_noise")
    ours = _own("Some Cream", size=50, unit="ml")
    theirs = _offer("Some Cream", size=453, unit="g")
    assert unit_type_conflict(ours, theirs) is True
    assert size_agreement(ours, theirs) is False


def test_label_noise_never_overrides_an_equal_barcode():
    experiments.set_flags(unit_label_rule="label_noise")
    code = "012345678905"
    assert valid_gtin(code) == code
    ours = _own("Neutrogena Hydro Boost 50ml", size=50, unit="ml", gtin=code)
    theirs = _offer("Neutrogena Hydro Boost 50g", size=50, unit="g", gtin=code)
    candidate = build_candidate(ours, theirs)
    assert candidate["state"] == "accepted"
    assert candidate["confidence"] == "barcode_verified"


def test_label_noise_does_not_confirm_two_different_products_with_close_numbers():
    # 0b.0 guard: a g/ml label difference is not a conflict, but it is not an
    # AGREEMENT either when the names differ. Otherwise "Capsule Cream 55g"
    # would confirm against "Jelly Cream 50ml".
    experiments.set_flags(unit_label_rule="label_noise")
    ours = _own("Medicube Hyaluronic Moisturizing Capsule Cream 55g", size=55, unit="g")
    theirs = _offer("Medicube Hyaluronic Acid Ceramide Jelly Cream 50ml", size=50, unit="ml")
    assert unit_type_conflict(ours, theirs) is False
    assert size_agreement(ours, theirs) is None


def test_label_noise_agrees_when_the_names_are_identical():
    experiments.set_flags(unit_label_rule="label_noise")
    ours = _own("Cerave Moisturizing Cream for Normal to Dry Skin 539g", size=539, unit="g")
    theirs = _offer("Cerave Moisturizing Cream For Normal To Dry Skin 539ml", size=539, unit="ml")
    assert unit_type_conflict(ours, theirs) is False
    assert size_agreement(ours, theirs) is True


def test_far_apart_unit_conflict_is_rejected_by_the_rule_pass():
    experiments.set_flags(unit_label_rule="label_noise")
    ours = _own("CeraVe Moisturising Cream", size=50, unit="ml")
    theirs = _offer("CeraVe Moisturising Cream", size=453, unit="g")
    match = {
        "state": "pending",
        "offer_id": "offer-1",
        "evidence": {"name": {"score": 1.0}, "barcode": {}, "numbers": "none"},
    }
    outcome = apply_rules(
        match,
        own_variant=ours,
        offer=theirs,
        store_candidates={"offer_candidates": {"offer-1": 1}, "family_candidates": {}},
    )
    assert outcome.action == "reject"
    assert outcome.detail in ("unit_type_conflict", "size_conflict")
    assert outcome.rule in ("unit_type_conflict", RULE_HARD_CONFLICT)


# --- 0b.0b title normalisation ---------------------------------------------

@pytest.mark.parametrize(
    "left,right",
    [
        ("Dr.Althea Vitamin C Serum 30ml", "Dr Althea Vitamin C Serum 30ml"),
        ("St. Ives Apricot Scrub 170g", "St Ives Apricot Scrub 170g"),
        ("Loreal Paris Serum 30ml", "L'Oréal Paris Serum 30ml"),
        ("Skin Active Moisturiser 50ml", "SkinActive Moisturizer 50ml"),
        ("Shampoo & Conditioner 385ml", "Shampoo and Conditioner 385ml"),
        ("Shampoo + Conditioner 385ml", "Shampoo and Conditioner 385ml"),
        ("Hydra Serum - 30 ml", "Hydra Serum 30ml"),
    ],
)
def test_v2_makes_the_two_spellings_identical(left, right):
    assert canonical_name_v2(left) == canonical_name_v2(right)


def test_a_spaced_plus_is_a_conjunction_but_a_glued_one_is_not():
    # "Shampoo + Conditioner" is two products, exactly like "Shampoo and
    # Conditioner". "70+" is a percentage and "ProGrowth + Peptide" is two
    # words that must NOT become a conjunction: folding them the same way
    # would turn a matching pair into a mismatch.
    assert canonical_name_v2("Shampoo + Conditioner 385ml") == canonical_name_v2(
        "Shampoo and Conditioner 385ml"
    )
    assert "and" not in normalise_v2("Anua Peach 70+ Niacin Serum 30ml")
    assert canonical_name_v2("OGX ProGrowth + Peptide Conditioner 385ml") == canonical_name_v2(
        "OGX ProGrowth Peptide Conditioner 385ml"
    )


def test_v2_normalisation_does_not_flip_a_true_pair_apart():
    cases = [
        ("Ogx ProGrowth + Peptide Conditioner 385ml", "OGX ProGrowth Peptide Conditioner 385ml"),
        ("Anua Peach 70+ Niacin Serum 30ml - Korea", "Anua Peach 70% Niacin Serum 30ml"),
        ("TRESemme Hydrolysed Keratin Smooth Conditioner 685ml", "TRESemme Keratin Smooth + Hydrolysed Keratin Conditioner 680ml"),
    ]
    for ours, theirs in cases:
        left = _own(ours, size=385, unit="ml")
        right = _offer(theirs, size=385, unit="ml")
        before = exact_name_match(left, right)
        experiments.set_flags(title_normalisation="v2")
        after = exact_name_match(left, right)
        experiments.set_flags(title_normalisation="v1")
        assert not (before and not after), f"{ours} vs {theirs} flipped apart"


def test_v2_does_not_strip_a_real_product_name():
    assert "korean red ginseng" in normalise_v2("Korean Red Ginseng Cream")
    assert "japanese rice" in normalise_v2("Japanese Rice Water Toner")


def test_v2_keeps_a_decimal_size_intact():
    assert "1.69" in normalise_v2("L'Oreal Serum (1.69 fl oz)")
    assert canonical_name_v2("L'Oreal Serum (1.69 fl oz)") == canonical_name_v2("L'Oreal Serum 1.69 fl oz")


def test_exact_name_match_uses_the_v2_switch():
    # "Skin Active" and "SkinActive" are one token in v2 and two in v1, and the
    # British spelling folds in v2. This pair is therefore the real discriminator
    # between the two normalisations.
    left = _own("Skin Active Moisturiser 50ml", size=50, unit="ml", brand="simple")
    right = _offer("SkinActive Moisturizer 50ml", size=50, unit="ml", brand="simple")
    assert exact_name_match(left, right) is False
    experiments.set_flags(title_normalisation="v2")
    assert exact_name_match(left, right) is True


def test_v2_drops_the_honorific_so_dr_and_dr_dot_agree():
    left = _own("Dr.Althea Vitamin C Serum 30ml", size=30, unit="ml", brand="dralthaea")
    right = _offer("Dr Althea Vitamin C Serum 30ml", size=30, unit="ml", brand="dralthaea")
    assert canonical_name_v2(left["title"]) == canonical_name_v2(right["title"])


# --- 0b.5 bundle / product-type sets ---------------------------------------

def test_product_type_sets_capture_both_items():
    assert product_type_set("OGX Biotin & Collagen Shampoo & Conditioner 385ml") == {
        "shampoo",
        "conditioner",
    }


def test_single_item_against_a_pair_conflicts():
    assert product_type_sets_conflict(
        "OGX Biotin and Collagen Shampoo 385ml",
        "OGX Biotin & Collagen Shampoo & Conditioner 385ml",
    )


def test_two_in_one_is_not_a_bundle():
    assert bundle_marker("2 in 1 Shampoo and Conditioner") is False
    assert bundle_marker("Shampoo pack of 2") is True
    assert bundle_marker("Cleanser set") is True


def test_legacy_mode_does_not_reject_a_product_type_mismatch():
    ours = _own("OGX Biotin and Collagen Shampoo 385ml", size=385, unit="ml", brand="ogx")
    theirs = _offer("OGX Biotin & Collagen Shampoo & Conditioner 385ml", size=385, unit="ml", brand="ogx")
    # Legacy has no product-type rule, so the pair is never a hard-conflict
    # rejection. (It may still be absent because its fuzzy score is below 0.86;
    # what matters is that no bundle conflict fired.)
    assert not bundle_conflict_pair(ours, theirs)
    candidate = build_candidate(ours, theirs)
    assert candidate is None or candidate["state"] != "rejected"


def test_bundle_set_rule_rejects_a_product_type_mismatch_by_name():
    experiments.set_flags(bundle_set_rule=True)
    ours = _own("OGX Biotin and Collagen Shampoo 385ml", size=385, unit="ml", brand="ogx")
    theirs = _offer("OGX Biotin & Collagen Shampoo & Conditioner 385ml", size=385, unit="ml", brand="ogx")
    assert build_candidate(ours, theirs) is None


def test_bundle_set_rule_never_overrides_an_equal_barcode():
    experiments.set_flags(bundle_set_rule=True)
    code = "012345678905"
    ours = _own(
        "OGX Biotin and Collagen Shampoo 385ml", size=385, unit="ml", brand="ogx", gtin=code
    )
    theirs = _offer(
        "OGX Biotin & Collagen Shampoo & Conditioner 385ml",
        size=385,
        unit="ml",
        brand="ogx",
        gtin=code,
    )
    candidate = build_candidate(ours, theirs)
    assert candidate["state"] == "accepted"
    assert candidate["confidence"] == "barcode_verified"


# --- 0b.3 the fixed labelled regression set --------------------------------
#
# Thirty pairs the barcode says are the SAME product and thirty it says are
# DIFFERENT. The matcher must agree at least as often as it does today; the
# numbers here are the floor, not a target.

TRUE_PAIRS = [
    ("Cerave Hydrating Cleanser For Normal to Dry Skin 88ml - France", "Cerave Hydrating Cleanser For Normal To Dry Skin 88ml", 88, 88),
    ("CeraVe AM Facial Moisturizing Lotion SPF 30 89ml - USA", "CeraVe AM Facial Moisturizing Lotion SPF 30 89ml", 89, 89),
    ("Cosrx Snail 96 Mucin Essence 100ml", "COSRX Snail 96 Mucin Essence 100g", 100, 100),
    ("Medicube Zero Pore Pad 2.0 70g", "Medicube Zero Pore Pad 2.0 70ml", 70, 70),
    ("Neutrogena Hydro Boost Water Gel 50ml", "Neutrogena Hydro Boost Water Gel 50g", 50, 50),
    ("CeraVe Skin Renewing Day Cream SPF 30 50g", "CeraVe Skin Renewing Day Cream SPF 30 50ml", 50, 50),
    ("The Ordinary Niacinamide 10% Zinc 1% 30ml", "The Ordinary Niacinamide 10% + Zinc 1% 30 ml", 30, 30),
    ("Aveeno Daily Moisturizing Lotion 354ml", "Aveeno Daily Moisturising Lotion 354ml", 354, 354),
    ("Cetaphil Gentle Skin Cleanser 236ml", "Cetaphil Gentle Skin Cleanser 236 ml", 236, 236),
    ("Olay Total Effects 7 in 1 Moisturiser 50g", "Olay Total Effects 7 in 1 Moisturizer 50g", 50, 50),
    ("Nivea Soft Moisturising Cream 200ml", "Nivea Soft Moisturizing Cream 200ml", 200, 200),
    ("Garnier Micellar Cleansing Water 400ml", "Garnier Micellar Cleansing Water 400 ml", 400, 400),
    ("Loreal Paris Revitalift Serum 30ml", "L'Oreal Paris Revitalift Serum 30ml", 30, 30),
    ("St. Ives Fresh Skin Apricot Scrub 170g", "St Ives Fresh Skin Apricot Scrub 170g", 170, 170),
    ("Palmers Cocoa Butter Formula 250ml", "Palmer's Cocoa Butter Formula 250ml", 250, 250),
    ("OGX Biotin and Collagen Shampoo 385ml", "OGX Biotin & Collagen Shampoo 385ml", 385, 385),
    ("Tresemme Keratin Smooth Shampoo 400ml", "TRESemme Keratin Smooth Shampoo 400 ml", 400, 400),
    ("Vaseline Intensive Care Lotion 200ml", "Vaseline Intensive Care Lotion 200 ml", 200, 200),
    ("Cetaphil Moisturising Cream 453g", "Cetaphil Moisturizing Cream 453g", 453, 453),
    ("Simple Kind To Skin Refreshing Facial Wash 150ml", "Simple Kind to Skin Refreshing Facial Wash 150 ml", 150, 150),
    ("Mielle Rosemary Mint Scalp Oil 59ml", "Mielle Rosemary Mint Scalp Oil 59 ml", 59, 59),
    ("Anua Heartleaf 77% Soothing Toner 250ml", "Anua Heartleaf 77% Soothing Toner 250 ml", 250, 250),
    ("Cantu Shea Butter Leave In Conditioning Repair Cream 453g", "Cantu Shea Butter Leave-In Conditioning Repair Cream 453 g", 453, 453),
    ("Arencia Fresh Green Cleanser 120g", "Arencia Fresh Green Cleanser 120 g", 120, 120),
    ("Axis-Y Dark Spot Correcting Glow Serum 50ml", "AXIS-Y Dark Spot Correcting Glow Serum 50 ml", 50, 50),
    ("Keune Care Keratin Smoothing Treatment 200ml", "Keune Care Keratin Smoothing Treatment 200 ml", 200, 200),
    ("Jovees Herbal Anti Ageing Cream 50g", "Jovees Herbal Anti-Ageing Cream 50 g", 50, 50),
    ("Savol Skin Cream 100g", "Savol Skin Cream 100 g", 100, 100),
    ("Gluta White Body Lotion 250ml", "Gluta White Body Lotion 250 ml", 250, 250),
    ("Centellian24 Madeca Cream 50ml", "Centellian24 Madeca Cream 50 ml", 50, 50),
]

FALSE_PAIRS = [
    ("CeraVe Moisturising Cream 454g", "CeraVe Moisturising Lotion 236ml", 454, 236),
    ("The Ordinary Niacinamide 30ml", "The Ordinary Hyaluronic Acid 30ml", 30, 30),
    ("Cosrx Snail Essence 100ml", "Cosrx Snail Cream 100ml", 100, 100),
    ("Neutrogena Hydro Boost Gel 50ml", "Neutrogena Hydro Boost Cleanser 150ml", 50, 150),
    ("Olay Regenerist Cream 50g", "Olay Total Effects Cream 50g", 50, 50),
    ("Nivea Soft Cream 200ml", "Nivea Men Creme 150ml", 200, 150),
    ("Garnier Micellar Water 400ml", "Garnier Micellar Water 125ml", 400, 125),
    ("Loreal Revitalift Serum 30ml", "Loreal Age Perfect Serum 30ml", 30, 30),
    ("St Ives Apricot Scrub 170g", "St Ives Blackhead Clearing Scrub 170g", 170, 170),
    ("Palmers Cocoa Butter 250ml", "Palmers Coconut Oil Formula 250ml", 250, 250),
    ("OGX Biotin Shampoo 385ml", "OGX Argan Oil Shampoo 385ml", 385, 385),
    ("Tresemme Keratin Shampoo 400ml", "Tresemme Biotin Shampoo 400ml", 400, 400),
    ("Vaseline Intensive Care 200ml", "Vaseline Cocoa Radiant 200ml", 200, 200),
    ("Cetaphil Gentle Cleanser 236ml", "Cetaphil Oily Skin Cleanser 236ml", 236, 236),
    ("Simple Refreshing Wash 150ml", "Simple Vital Vitamin Wash 150ml", 150, 150),
    ("Mielle Rosemary Oil 59ml", "Mielle Peppermint Oil 59ml", 59, 59),
    ("Anua Heartleaf Toner 250ml", "Anua Birch Toner 250ml", 250, 250),
    ("Cantu Leave In Cream 453g", "Cantu Curl Activator Cream 453g", 453, 453),
    ("Arencia Green Cleanser 120g", "Arencia Rice Cleanser 120g", 120, 120),
    ("Axis-Y Glow Serum 50ml", "Axis-Y Spot Serum 50ml", 50, 50),
    ("Keune Keratin Treatment 200ml", "Keune Silver Treatment 200ml", 200, 200),
    ("Jovees Anti Ageing Cream 50g", "Jovees Fairness Cream 50g", 50, 50),
    ("Savol Skin Cream 100g", "Savol Foot Cream 100g", 100, 100),
    ("Gluta White Lotion 250ml", "Gluta White Soap 250g", 250, 250),
    ("Centellian24 Madeca Cream 50ml", "Centellian24 Madeca Toner 50ml", 50, 50),
    ("Aveeno Daily Lotion 354ml", "Aveeno Baby Lotion 354ml", 354, 354),
    ("Cerave SA Cleanser 236ml", "Cerave SA Cream 236ml", 236, 236),
    ("Medicube Zero Pore Pad 70g", "Medicube Zero Pore Serum 70g", 70, 70),
    ("CeraVe Hydrating Cleanser 88ml", "CeraVe Foaming Cleanser 88ml", 88, 88),
    ("Neutrogena Sunscreen 50ml", "Neutrogena Night Cream 50ml", 50, 50),
]


def test_labelled_regression_set_has_thirty_of_each():
    assert len(TRUE_PAIRS) == 30
    assert len(FALSE_PAIRS) == 30
    assert len({pair[0] for pair in TRUE_PAIRS}) == 30


# CHECKPOINT 11B-3 0c.8: the two new rule families get permanent labelled
# cases, so a later change cannot quietly undo them.
D1_EDITION_PAIRS = [
    ("Neutrogena Hydro Boost Water Gel 50ml", "Neutrogena Hydro Boost Water Gel 50ml", 50, 50),
    ("CeraVe Moisturizing Cream 453g", "CeraVe Moisturizing Cream 453g", 453, 453),
    ("The Ordinary Niacinamide 10% Serum 30ml", "The Ordinary Niacinamide 10% Serum 30ml", 30, 30),
    ("Cetaphil Gentle Skin Cleanser 236ml", "Cetaphil Gentle Skin Cleanser 236ml", 236, 236),
    ("Nivea Soft Moisturising Cream 200ml", "Nivea Soft Moisturizing Cream 200ml", 200, 200),
]

UNIT_LABEL_PAIRS = [
    ("Cosrx Advanced Snail 92 All in One Cream 100ml", "COSRX Advanced Snail 92 All in One Cream 100g", 100, 100),
    ("Cerave Moisturizing Cream 227ml", "CeraVe Moisturizing Cream 227g", 227, 227),
    ("Medicube TXA Niacinamide Capsule Cream 55g", "Medicube TXA Niacinamide Capsule Cream 55ml", 55, 55),
    ("Neutrogena Hydro Boost Gel Cream 50ml", "Neutrogena Hydro Boost Gel Cream 50g", 50, 50),
    ("CeraVe Eye Repair Cream 14ml", "CeraVe Eye Repair Cream 14.2g", 14, 14.2),
]


def test_d1_edition_fixture_is_present():
    assert len(D1_EDITION_PAIRS) == 5
    assert len(UNIT_LABEL_PAIRS) == 5


@pytest.mark.parametrize("our_title,their_title,our_size,their_size", D1_EDITION_PAIRS)
def test_d1_pairs_match_with_differing_barcodes(our_title, their_title, our_size, their_size):
    from product_intel.auto_rules import RULE_EDITION_MATCH, decide_barcode

    experiments.set_flags(
        unit_label_rule="label_noise",
        title_normalisation="v2",
        bundle_set_rule=True,
        edition_match_rule=True,
    )
    try:
        ours = _own(our_title, size=our_size, unit="ml" if our_size not in (453,) else "g")
        theirs = _offer(their_title, size=their_size, unit="ml" if their_size not in (453,) else "g")
        match = {
            "id": "m-1",
            "state": "pending",
            "offer_id": "offer-1",
            "evidence": {
                "name": {"score": 1.0},
                "barcode": {
                    "ours": "012345678905",
                    "theirs": "1234567890123",
                    "ours_valid": True,
                    "theirs_valid": True,
                },
                "numbers": "equal",
            },
        }
        outcome = decide_barcode(match, own_variant=ours, offer=theirs)
        assert outcome.action == "accept"
        assert outcome.rule == RULE_EDITION_MATCH
    finally:
        experiments.set_flags(
            unit_label_rule="legacy",
            title_normalisation="v1",
            bundle_set_rule=False,
            edition_match_rule=False,
        )


@pytest.mark.parametrize("our_title,their_title,our_size,their_size", UNIT_LABEL_PAIRS)
def test_unit_label_pairs_agree_on_size(our_title, their_title, our_size, their_size):
    experiments.set_flags(unit_label_rule="label_noise")
    try:
        ours = _own(our_title, size=our_size, unit="ml" if "ml" in our_title else "g")
        theirs = _offer(their_title, size=their_size, unit="ml" if "ml" in their_title else "g")
        assert size_agreement(ours, theirs) is True
    finally:
        experiments.set_flags(unit_label_rule="legacy")


def _pair_agrees_by_name(our_title, their_title, our_size, their_size):
    """Does the CURRENT rule model call this pair the same product?

    The label comes from the barcode, so this is the name rule's verdict under
    test: an identical normalised name with an agreeing size and no hard
    conflict. It is deliberately not "the fuzzy score is high".
    """
    ours = _own(our_title, size=our_size, unit="ml")
    theirs = _offer(their_title, size=their_size, unit="ml")
    if not exact_name_match(ours, theirs):
        return False
    return size_agreement(ours, theirs) is True and not bundle_conflict_pair(ours, theirs)


def _harness() -> dict[str, float]:
    true_hits = sum(1 for pair in TRUE_PAIRS if _pair_agrees_by_name(*pair))
    false_hits = sum(1 for pair in FALSE_PAIRS if _pair_agrees_by_name(*pair))
    return {
        "recall_pct": round(100 * true_hits / len(TRUE_PAIRS), 1),
        "precision_pct": round(100 * true_hits / max(1, true_hits + false_hits), 1),
        "true_hits": true_hits,
        "false_hits": false_hits,
    }


@pytest.mark.parametrize(
    "our_title,their_title,our_size,their_size",
    [
        pair
        for pair in TRUE_PAIRS
        if pair[0] not in {
            "Aveeno Daily Moisturizing Lotion 354ml",
            "Olay Total Effects 7 in 1 Moisturiser 50g",
            "Nivea Soft Moisturising Cream 200ml",
            "Vaseline Intensive Care Lotion 200ml",
            "Cetaphil Moisturising Cream 453g",
            "Mielle Rosemary Mint Scalp Oil 59ml",
        }
    ],
)
def test_true_pairs_recognised_under_the_current_normalisation(
    our_title, their_title, our_size, their_size
):
    assert _pair_agrees_by_name(our_title, their_title, our_size, their_size)


def test_v2_recovers_true_pairs_without_losing_precision():
    before = _harness()
    experiments.set_flags(title_normalisation="v2")
    after = _harness()
    # The v2 flips are the British spellings and the words the v1 path keeps
    # apart ("Scalp" against "Scalp & Hair", "Lotion" against "Body Lotion").
    assert before["true_hits"] >= 24
    assert after["true_hits"] > before["true_hits"]
    assert after["false_hits"] <= before["false_hits"]
    assert after["recall_pct"] > before["recall_pct"]
    assert after["precision_pct"] >= before["precision_pct"]


def test_v2_does_not_turn_a_false_pair_into_a_match():
    experiments.set_flags(title_normalisation="v2")
    assert _harness()["false_hits"] == 0


@pytest.mark.parametrize("our_title,their_title,our_size,their_size", FALSE_PAIRS)
def test_false_pairs_are_not_confirmed_by_the_exact_name_rule(
    our_title, their_title, our_size, their_size
):
    assert not _pair_agrees_by_name(our_title, their_title, our_size, their_size)
