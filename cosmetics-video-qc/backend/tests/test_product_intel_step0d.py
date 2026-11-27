"""CHECKPOINT 11B-4 Step 0d.1: D7 size tolerance and D8 descriptor matching.

D7 (owner decision): sizes within 2% inside ONE unit family are equal; beyond
2% they are different variants; a g/ml pair is decided only by the unit-label
rule.

D8 (owner decision): a descriptor-only difference at score >= 0.86 is the same
product when every hard check holds. The threshold is not lowered, and a
one-sided number or variant word is allowed but recorded.

Both are behind flags that default to off, so nothing here changes the live
worker until tranche C.
"""

from __future__ import annotations

import pytest

from product_intel import experiments
from product_intel.auto_rules import (
    RULE_BARCODE_DIFFERS,
    RULE_BARCODE_MATCH,
    RULE_EDITION_MATCH,
    apply_rules,
    decide_barcode,
    descriptor_evidence,
    edition_match_conditions,
    edition_match_failure,
)
from product_intel.matching import (
    form_conflict_d8,
    ingredient_mismatch,
    one_sided_ingredient,
    one_sided_terms,
    size_equal_within_family,
    size_tolerance_used,
    variant_conflict_d8,
)

CEREVE = "0079400300005"
OTHER = "3614229604758"


@pytest.fixture(autouse=True)
def _flags_on():
    experiments.set_flags(
        unit_label_rule="label_noise",
        title_normalisation="v2",
        bundle_set_rule=True,
        edition_match_rule=True,
        descriptor_match_rule=True,
    )
    yield
    experiments.set_flags(
        unit_label_rule="legacy",
        title_normalisation="v1",
        bundle_set_rule=False,
        edition_match_rule=False,
        descriptor_match_rule=False,
    )


def _row(prefix, title, *, size, unit="ml", brand="cerave", **extra):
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


def _match(*, ours_barcode=CEREVE, theirs_barcode=OTHER, numbers="none", state="pending"):
    return {
        "id": "m-1",
        "state": state,
        "confidence": "name_medium",
        "offer_id": "offer-1",
        "evidence": {
            "name": {"score": 0.93},
            "barcode": {
                "ours": ours_barcode,
                "theirs": theirs_barcode,
                "ours_valid": bool(ours_barcode),
                "theirs_valid": bool(theirs_barcode),
            },
            "numbers": numbers,
        },
    }


# --- D7 ---------------------------------------------------------------------

def test_236_against_237_ml_is_equal_within_family():
    ours = _row("own", "Cerave Hydrating Cleanser 236ml", size=236)
    theirs = _row("offer", "Cerave Hydrating Cleanser 237ml", size=237)
    assert size_equal_within_family(ours, theirs) is True
    assert size_tolerance_used(ours, theirs) is not None


def test_680_against_685_ml_is_equal_within_family():
    ours = _row("own", "Tresemme Keratin Smooth Conditioner 680ml", size=680, brand="tresemme")
    theirs = _row("offer", "Tresemme Keratin Smooth Conditioner 685ml", size=685, brand="tresemme")
    assert size_equal_within_family(ours, theirs) is True


def test_454_against_453_g_is_equal_within_family():
    ours = _row("own", "Cerave Moisturising Cream 454g", size=454, unit="g")
    theirs = _row("offer", "Cerave Moisturising Cream 453g", size=453, unit="g")
    assert size_equal_within_family(ours, theirs) is True


def test_50_against_100_ml_fails():
    ours = _row("own", "Cerave Cleanser 50ml", size=50)
    theirs = _row("offer", "Cerave Cleanser 100ml", size=100)
    assert size_equal_within_family(ours, theirs) is False


def test_units_are_converted_before_comparing():
    ours = _row("own", "Cerave Cream 1000ml", size=1000)
    theirs = _row("offer", "Cerave Cream 1l", size=1, unit="l")
    assert size_equal_within_family(ours, theirs) is True


def test_ml_against_g_is_not_decided_by_the_tolerance():
    # D7: a unit-family difference is decided ONLY by the unit-label rule, so the
    # tolerance must return False and leave the decision to that rule.
    ours = _row("own", "Cerave Cream 50ml", size=50)
    theirs = _row("offer", "Cerave Cream 50g", size=50, unit="g")
    assert size_equal_within_family(ours, theirs) is False
    assert size_tolerance_used(ours, theirs) is None
    conditions = edition_match_conditions(
        _match(), own_variant=ours, offer=theirs
    )
    # The unit-label rule (identical name, numbers within 10%) still passes it.
    assert conditions["size_ok"] is True


def test_an_unsized_side_cannot_use_the_tolerance():
    ours = _row("own", "Cerave Cream 453g", size=453, unit="g")
    theirs = {
        "id": "offer-1",
        "title": "Cerave Cream",
        "brand_key": "cerave",
        "brand_raw": "CERAVE",
        "size_value": None,
        "size_unit": None,
    }
    assert size_equal_within_family(ours, theirs) is False


# --- D8 ---------------------------------------------------------------------

def test_one_sided_number_is_allowed_and_recorded():
    ours = _row("own", "Cerave Anti-Dandruff Hydrating Shampoo 355ml", size=355)
    theirs = _row("offer", "Cerave 1% Anti-Dandruff Hydrating Shampoo 355ml", size=355)
    conditions = edition_match_conditions(_match(), own_variant=ours, offer=theirs)
    assert edition_match_failure(conditions) is None
    evidence = descriptor_evidence(ours, theirs)
    assert evidence["one_sided_numbers"]["theirs"] == ["1"]
    assert evidence["one_sided_numbers"]["ours"] == []


def test_a_conflicting_number_fails():
    ours = _row("own", "Cerave Retinol Serum 0.5% 30ml", size=30)
    theirs = _row("offer", "Cerave Retinol Serum 1% 30ml", size=30)
    conditions = edition_match_conditions(
        _match(numbers="differ"), own_variant=ours, offer=theirs
    )
    assert conditions["no_number_conflict"] is False


def test_a_conflicting_spf_fails():
    ours = _row("own", "Cerave Day Cream SPF 15 50ml", size=50)
    theirs = _row("offer", "Cerave Day Cream SPF 30 50ml", size=50)
    conditions = edition_match_conditions(
        _match(numbers="differ"), own_variant=ours, offer=theirs
    )
    assert conditions["no_number_conflict"] is False


def test_body_oil_against_body_oil_gel_fails_on_form():
    ours = _row("own", "Vaseline Intensive Care Vitamin B3 Body Oil 200ml", size=200, brand="vaseline")
    theirs = _row("offer", "Vaseline Intensive Care Vitamin B3 Body Oil Gel 200ml", size=200, brand="vaseline")
    assert form_conflict_d8(ours, theirs) is True
    conditions = edition_match_conditions(_match(), own_variant=ours, offer=theirs)
    assert conditions["no_form_conflict"] is False


def test_men_against_women_fails_on_variant():
    ours = _row("own", "Nivea Face Wash For Men 100ml", size=100, brand="nivea")
    theirs = _row("offer", "Nivea Face Wash For Women 100ml", size=100, brand="nivea")
    assert variant_conflict_d8(ours, theirs) == {"gender"}
    conditions = edition_match_conditions(_match(), own_variant=ours, offer=theirs)
    assert conditions["no_variant_conflict"] is False


def test_different_named_actives_fail():
    ours = _row("own", "Cerave Niacinamide Serum 30ml", size=30)
    theirs = _row("offer", "Cerave Hyaluronic Acid Serum 30ml", size=30)
    assert ingredient_mismatch(ours, theirs)
    conditions = edition_match_conditions(_match(), own_variant=ours, offer=theirs)
    assert conditions["no_ingredient_conflict"] is False


def test_a_dropped_active_is_not_a_pure_descriptor():
    # The Medicube case the owner called doubtful: one side names Peptide, the
    # other names no active at all. D8 does not confirm it.
    ours = _row("own", "Medicube Zero Pore One Day Peptide Serum 30ml", size=30, brand="medicube")
    theirs = _row("offer", "Medicube Zero Pore One-Day Serum 30ml", size=30, brand="medicube")
    assert one_sided_ingredient(ours, theirs) is True
    assert edition_match_conditions(_match(), own_variant=ours, offer=theirs)[
        "no_ingredient_conflict"
    ] is False


def test_a_shared_active_is_allowed():
    ours = _row("own", "Cerave Niacinamide Serum 30ml", size=30)
    theirs = _row("offer", "Cerave Niacinamide 10% Serum 30ml", size=30)
    assert ingredient_mismatch(ours, theirs) == set()
    assert one_sided_ingredient(ours, theirs) is False


def test_descriptor_pair_is_accepted_only_when_the_flag_is_on():
    ours = _row("own", "Cerave Anti-Dandruff Hydrating Shampoo 355ml", size=355)
    theirs = _row("offer", "Cerave 1% Anti-Dandruff Hydrating Shampoo 355ml", size=355)
    match = _match(ours_barcode="", theirs_barcode="")
    outcome = apply_rules(match, own_variant=ours, offer=theirs)
    assert outcome.action == "accept"
    assert outcome.detail == "descriptor_match"

    experiments.set_flags(descriptor_match_rule=False)
    match = _match(ours_barcode="", theirs_barcode="")
    with_flag_off = apply_rules(match, own_variant=ours, offer=theirs)
    # Without the flag the pair falls through to the ordinary score rule; what
    # matters is it is not accepted as a descriptor match.
    assert with_flag_off.detail != "descriptor_match"


def test_the_medicube_pair_stays_pending():
    ours = _row("own", "Medicube Zero Pore One Day Peptide Serum 30ml", size=30, brand="medicube")
    theirs = _row("offer", "Medicube Zero Pore One-Day Serum 30ml", size=30, brand="medicube")
    match = _match(ours_barcode="", theirs_barcode="")
    outcome = apply_rules(match, own_variant=ours, offer=theirs)
    assert outcome.action != "accept"


def test_equal_barcode_is_never_overridden():
    ours = _row("own", "Cerave Cream 453g", size=453, unit="g")
    theirs = _row("offer", "Cerave Cream 453g", size=453, unit="g")
    match = _match(ours_barcode=CEREVE, theirs_barcode=CEREVE)
    outcome = decide_barcode(match, own_variant=ours, offer=theirs)
    assert outcome.action == "accept"
    assert outcome.rule == RULE_BARCODE_MATCH


def test_a_real_difference_keeps_the_barcode_veto():
    ours = _row("own", "Cerave Cream 453g", size=453, unit="g")
    theirs = _row("offer", "Cerave Lotion 236ml", size=236)
    match = _match()
    outcome = decide_barcode(match, own_variant=ours, offer=theirs)
    assert outcome.action == "reject"
    assert outcome.rule == RULE_BARCODE_DIFFERS


def test_edition_match_records_the_tolerance_and_one_sided_words():
    ours = _row("own", "Cerave Acne Control Cleanser 236ml", size=236)
    theirs = _row("offer", "Cerave 1% Acne Control Cleanser 237ml", size=237)
    match = _match()
    conditions = edition_match_conditions(match, own_variant=ours, offer=theirs)
    assert edition_match_failure(conditions) is None
    evidence = descriptor_evidence(ours, theirs)
    assert evidence["size_tolerance_pct"] is not None
    assert evidence["one_sided_numbers"]["theirs"] == ["1"]


def test_one_sided_terms_lists_a_variant_word():
    ours = _row("own", "Cerave Cleanser 200ml", size=200)
    theirs = _row("offer", "Cerave Cleanser Sensitive 200ml", size=200)
    terms = one_sided_terms(ours, theirs)
    assert terms["variant_words"].get("skin_type", {}).get("side") == "theirs"


def test_the_edition_rule_still_requires_a_differing_barcode():
    # An equal barcode is decided by the barcode rule, never as an edition.
    ours = _row("own", "Cerave Cream 453g", size=453, unit="g")
    theirs = _row("offer", "Cerave Cream 453g", size=453, unit="g")
    match = _match(ours_barcode=CEREVE, theirs_barcode=CEREVE)
    assert decide_barcode(match, own_variant=ours, offer=theirs).rule != RULE_EDITION_MATCH
