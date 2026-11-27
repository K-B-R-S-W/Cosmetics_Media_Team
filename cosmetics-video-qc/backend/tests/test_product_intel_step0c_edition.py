"""CHECKPOINT 11B-3 Step 0c.2: the D1 edition-match rule.

D1 (owner decision): when both barcodes are valid and DIFFER, the pair is the
same product with an edition badge only if the names are identical under the v2
normaliser, the brand is the same, the size is equal after the unit-label rule
with no tolerance, and there is no bundle, number, variant or form conflict.
Anything else keeps the veto. An equal barcode is never overridden.

``EDITION_MATCH_RULE`` defaults to False, so every test here turns it on
explicitly and the live worker behaviour is unchanged.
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
    edition_match_conditions,
    edition_match_failure,
)

CEREVE_453 = "0079400300005"
NEUTROGENA_50 = "0705010520301"


@pytest.fixture(autouse=True)
def _rules_on():
    experiments.set_flags(
        unit_label_rule="label_noise",
        title_normalisation="v2",
        bundle_set_rule=True,
        edition_match_rule=True,
    )
    yield
    experiments.set_flags(
        unit_label_rule="legacy",
        title_normalisation="v1",
        bundle_set_rule=False,
        edition_match_rule=False,
    )


def _row(prefix, title, *, size, unit="ml", brand="cerave", **extra):
    row = {
        "id": f"{prefix}-1",
        "title": title,
        "brand_key": brand,
        "brand_raw": brand.upper(),
        "size_value": size,
        "size_unit": unit,
        "size_text": f"{size}{unit}",
    }
    row.update(extra)
    return row


def _match(*, ours_barcode, theirs_barcode, numbers="none", state="pending"):
    return {
        "id": "match-1",
        "state": state,
        "confidence": "name_medium",
        "offer_id": "offer-1",
        "evidence": {
            "name": {"score": 1.0},
            "barcode": {
                "ours": ours_barcode,
                "theirs": theirs_barcode,
                "ours_valid": True,
                "theirs_valid": True,
            },
            "numbers": numbers,
        },
    }


def test_identical_names_and_sizes_with_differing_barcodes_match():
    ours = _row("own", "Neutrogena Hydro Boost Water Gel 50ml", size=50, brand="neutrogena")
    theirs = _row("offer", "Neutrogena Hydro Boost Water Gel 50ml", size=50, brand="neutrogena")
    match = _match(ours_barcode=NEUTROGENA_50, theirs_barcode="1234567890123")
    outcome = decide_barcode(match, own_variant=ours, offer=theirs)
    assert outcome.action == "accept"
    assert outcome.rule == RULE_EDITION_MATCH
    assert outcome.detail == "edition_match_different_barcode"
    assert outcome.state == "accepted"


def test_cerave_453g_edition_pair_matches():
    ours = _row("own", "CeraVe Moisturizing Cream 453g", size=453, unit="g")
    theirs = _row("offer", "CeraVe Moisturizing Cream 453g", size=453, unit="g")
    match = _match(ours_barcode=CEREVE_453, theirs_barcode="3614229604758")
    outcome = decide_barcode(match, own_variant=ours, offer=theirs)
    assert outcome.action == "accept"
    assert outcome.detail == "edition_match_different_barcode"


def test_the_evidence_records_both_barcodes_and_the_edition_label():
    ours = _row(
        "own",
        "CeraVe Moisturizing Cream 453g",
        size=453,
        unit="g",
        country_edition="france",
    )
    theirs = _row("offer", "CeraVe Moisturizing Cream 453g", size=453, unit="g")
    match = _match(ours_barcode=CEREVE_453, theirs_barcode="3614229604758")
    outcome = decide_barcode(match, own_variant=ours, offer=theirs)
    assert CEREVE_453 in outcome.note
    assert "3614229604758" in outcome.note
    assert "france" in outcome.note


def test_a_different_spf_keeps_the_veto():
    ours = _row("own", "Neutrogena Hydro Boost Water Gel SPF 25 50ml", size=50, brand="neutrogena")
    theirs = _row("offer", "Neutrogena Hydro Boost Water Gel SPF 50 50ml", size=50, brand="neutrogena")
    match = _match(
        ours_barcode=NEUTROGENA_50,
        theirs_barcode="1234567890123",
        numbers="differ",
    )
    outcome = decide_barcode(match, own_variant=ours, offer=theirs)
    assert outcome.action == "reject"
    assert outcome.rule == RULE_BARCODE_DIFFERS


def test_a_different_shade_keeps_the_veto():
    ours = _row("own", "CeraVe Moisturizing Cream 453g", size=453, unit="g", variant_key="light")
    ours["variant_text"] = "Light"
    theirs = _row("offer", "CeraVe Moisturizing Cream 453g", size=453, unit="g", variant_key="dark")
    theirs["variant_text"] = "Dark"
    match = _match(ours_barcode=CEREVE_453, theirs_barcode="3614229604758")
    outcome = decide_barcode(match, own_variant=ours, offer=theirs)
    assert outcome.action == "reject"


def test_a_different_size_keeps_the_veto():
    ours = _row("own", "CeraVe Moisturizing Cream 453g", size=453, unit="g")
    theirs = _row("offer", "CeraVe Moisturizing Cream 236g", size=236, unit="g")
    match = _match(ours_barcode=CEREVE_453, theirs_barcode="3614229604758")
    outcome = decide_barcode(match, own_variant=ours, offer=theirs)
    assert outcome.action == "reject"


def test_a_bundle_conflict_keeps_the_veto():
    ours = _row("own", "OGX Biotin Shampoo 385ml", size=385, brand="ogx")
    theirs = _row("offer", "OGX Biotin Shampoo & Conditioner 385ml", size=385, brand="ogx")
    match = _match(ours_barcode="012345678905", theirs_barcode="012345678912")
    outcome = decide_barcode(match, own_variant=ours, offer=theirs)
    assert outcome.action == "reject"


def test_a_number_conflict_keeps_the_veto():
    ours = _row("own", "The Ordinary Niacinamide 10% Serum 30ml", size=30, brand="theordinary")
    theirs = _row("offer", "The Ordinary Niacinamide 5% Serum 30ml", size=30, brand="theordinary")
    match = _match(
        ours_barcode="012345678905",
        theirs_barcode="012345678912",
        numbers="differ",
    )
    outcome = decide_barcode(match, own_variant=ours, offer=theirs)
    assert outcome.action == "reject"


def test_a_different_brand_keeps_the_veto():
    ours = _row("own", "CeraVe Moisturizing Cream 453g", size=453, unit="g", brand="cerave")
    theirs = _row("offer", "Cetaphil Moisturizing Cream 453g", size=453, unit="g", brand="cetaphil")
    match = _match(ours_barcode=CEREVE_453, theirs_barcode="3614229604758")
    conditions = edition_match_conditions(match, own_variant=ours, offer=theirs)
    assert conditions["same_brand"] is False
    assert edition_match_failure(conditions) == "same_brand"


def test_an_unsized_offer_cannot_satisfy_size_equal():
    # D1 needs an equal size. An unsized listing is the separate, guarded
    # size_not_stated rule, never an edition match.
    ours = _row("own", "CeraVe Moisturizing Cream 453g", size=453, unit="g")
    theirs = {
        "id": "offer-1",
        "title": "CeraVe Moisturizing Cream",
        "brand_key": "cerave",
        "brand_raw": "CERAVE",
        "size_value": None,
        "size_unit": None,
        "size_text": None,
    }
    match = _match(ours_barcode=CEREVE_453, theirs_barcode="3614229604758")
    conditions = edition_match_conditions(match, own_variant=ours, offer=theirs)
    # D7 renamed the condition: an unsized side cannot satisfy ``size_ok``.
    assert conditions["size_ok"] is False
    assert decide_barcode(match, own_variant=ours, offer=theirs).action == "reject"


def test_an_equal_barcode_is_never_overridden():
    ours = _row("own", "CeraVe Moisturizing Cream 453g", size=453, unit="g")
    theirs = _row("offer", "CeraVe Moisturizing Cream 453g", size=453, unit="g")
    match = _match(ours_barcode=CEREVE_453, theirs_barcode=CEREVE_453)
    outcome = decide_barcode(match, own_variant=ours, offer=theirs)
    assert outcome.action == "accept"
    assert outcome.rule == RULE_BARCODE_MATCH
    assert outcome.confidence == "barcode_verified"


def test_the_rule_is_off_by_default():
    experiments.set_flags(edition_match_rule=False)
    ours = _row("own", "CeraVe Moisturizing Cream 453g", size=453, unit="g")
    theirs = _row("offer", "CeraVe Moisturizing Cream 453g", size=453, unit="g")
    match = _match(ours_barcode=CEREVE_453, theirs_barcode="3614229604758")
    outcome = decide_barcode(match, own_variant=ours, offer=theirs)
    assert outcome.action == "reject"
    assert outcome.rule == RULE_BARCODE_DIFFERS


def test_apply_rules_never_reopens_a_rejected_edition_pair_as_pending():
    ours = _row("own", "CeraVe Moisturizing Cream 453g", size=453, unit="g")
    theirs = _row("offer", "CeraVe Moisturizing Cream 453g", size=453, unit="g")
    match = _match(
        ours_barcode=CEREVE_453,
        theirs_barcode="3614229604758",
        state="rejected",
    )
    match["reason"] = "barcode_conflict"
    match["decision_detail"] = "barcode_conflict"
    outcome = apply_rules(match, own_variant=ours, offer=theirs)
    assert outcome.action == "accept"
    assert outcome.state == "accepted"


def test_a_human_decision_survives_the_edition_rule():
    ours = _row("own", "CeraVe Moisturizing Cream 453g", size=453, unit="g")
    theirs = _row("offer", "CeraVe Moisturizing Cream 453g", size=453, unit="g")
    match = _match(ours_barcode=CEREVE_453, theirs_barcode="3614229604758")
    match["reviewed_by"] = "11111111-1111-1111-1111-111111111111"
    from product_intel.auto_rules import NO_CHANGE, apply_rules as rules

    assert rules(match, own_variant=ours, offer=theirs) is NO_CHANGE
