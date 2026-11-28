"""CHECKPOINT 11C Step 0e.2: the four audit guards.

Each guard exists because the owner's audit found a real mistake, so each one
has a test named after the mistake it prevents:

  0e.2a hour and duration claims   (Nivea 72h against 48h)
  0e.2b variant-line words        (Mielle Light, Tresemme Restoring)
  0e.2c unsized large gap         (Cosrx unsized, 62% lower)
  0e.2d name-only large gap       (Olay 73.5%)

A guard may only ever hold a pair for review; it must never turn an accept into
a rejection.
"""

from __future__ import annotations

import pytest

from product_intel import experiments
from product_intel.auto_rules import (
    LARGE_GAP_PCT,
    NAME_ONLY_GAP_PCT,
    RULE_REVIEW,
    apply_rules,
)
from product_intel.matching import (
    duration_claims,
    duration_conflict,
    one_sided_duration,
    variant_line_conflict,
)

CEREVE = "0079400300005"
OTHER = "3614229604758"


@pytest.fixture(autouse=True)
def _rules_on():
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


def _row(prefix, title, *, size=50, unit="ml", brand="nivea", price=1000.0, **extra):
    row = {
        "id": f"{prefix}-1",
        "title": title,
        "brand_key": brand,
        "brand_raw": brand.upper(),
        "size_value": size,
        "size_unit": unit,
        "size_text": f"{size}{unit}" if size else None,
        "effective_price_lkr": price,
    }
    row.update(extra)
    return row


def _match(*, ours_barcode="", theirs_barcode="", numbers="none", state="pending", score=0.95):
    return {
        "id": "m-1",
        "state": state,
        "confidence": "name_medium",
        "offer_id": "offer-1",
        "evidence": {
            "name": {"score": score},
            "barcode": {
                "ours": ours_barcode,
                "theirs": theirs_barcode,
                "ours_valid": bool(ours_barcode),
                "theirs_valid": bool(theirs_barcode),
            },
            "numbers": numbers,
        },
    }


# --- 0e.2a duration claims --------------------------------------------------

def test_duration_claims_normalise_units_to_hours():
    assert duration_claims(_row("a", "Nivea 72h Anti Perspirant 50ml")) == frozenset({72.0})
    assert duration_claims(_row("a", "Mask 3 days treatment")) == frozenset({72.0})
    assert duration_claims(_row("a", "Nivea 72 hours protection")) == frozenset({72.0})


def test_spf_is_not_a_duration():
    assert duration_claims(_row("a", "CeraVe Day Cream SPF 30 50ml")) == frozenset()


def test_a_bare_number_is_not_a_duration():
    # "Biotin + Repair 7" has no unit, so it is not a duration claim.
    assert duration_claims(_row("a", "TRESemme Biotin + Repair 7 Shampoo 685ml")) == frozenset()


def test_72h_against_48h_conflicts():
    ours = _row("own", "Nivea Black and White Invisible fresh 72h Anti Perspirant 50ml")
    theirs = _row("offer", "Nivea Black & White Invisible Fresh 48H Anti Perspirant 50ml")
    assert duration_conflict(ours, theirs) is True


def test_72h_against_no_duration_does_not_conflict():
    # One side stating a duration while the other states none is the descriptor
    # case that already matched; it must keep working.
    ours = _row("own", "Nivea Black and White Invisible fresh 72h Anti Perspirant 50ml")
    theirs = _row("offer", "Nivea Black & White Invisible Fresh Anti Perspirant 50ml")
    assert duration_conflict(ours, theirs) is False
    assert one_sided_duration(ours, theirs) is True


def test_hydra_pure_72h_still_matches_when_both_say_72h():
    ours = _row("own", "Loreal Elvive Hydra Pure 72H Conditioner 300ml", brand="loreal")
    theirs = _row("offer", "L'Oreal Elvive Hydra Pure 72H Rehydrating Conditioner 300ml", brand="loreal")
    assert duration_conflict(ours, theirs) is False


def test_a_duration_conflict_is_held_not_rejected():
    ours = _row("own", "Nivea Black and White Invisible fresh 72h Anti Perspirant 50ml")
    theirs = _row("offer", "Nivea Black & White Invisible Fresh 48H Anti Perspirant 50ml")
    outcome = apply_rules(_match(), own_variant=ours, offer=theirs)
    assert outcome.action == "pending"
    assert outcome.detail == "review_duration_conflict"
    assert outcome.rule == RULE_REVIEW


# --- 0e.2b variant-line words ----------------------------------------------

def test_light_against_regular_is_a_line_word_conflict():
    ours = _row("own", "Mielle Rosemary Mint Light Scalp and Hair Strengthening Oil 59ml", brand="mielle")
    theirs = _row("offer", "Mielle Rosemary Mint Scalp & Hair Strengthening Oil 59ml", brand="mielle")
    assert variant_line_conflict(ours, theirs) == {"light"}


def test_restoring_against_repair_7_is_a_line_word_conflict():
    ours = _row("own", "Tresemme Biotin Repair Restoring Shampoo 685ml", brand="tresemme")
    theirs = _row("offer", "TRESemme Biotin + Repair 7 Shampoo 685ml", brand="tresemme")
    assert "restoring" in variant_line_conflict(ours, theirs)


def test_identical_line_words_do_not_conflict():
    ours = _row("own", "Mielle Light Scalp Oil 59ml", brand="mielle")
    theirs = _row("offer", "Mielle Light Scalp Oil 59ml", brand="mielle")
    assert variant_line_conflict(ours, theirs) == set()


def test_a_line_word_holds_the_pair_for_review():
    ours = _row("own", "Mielle Rosemary Mint Light Scalp and Hair Strengthening Oil 59ml", brand="mielle")
    theirs = _row("offer", "Mielle Rosemary Mint Scalp & Hair Strengthening Oil 59ml", brand="mielle")
    outcome = apply_rules(_match(), own_variant=ours, offer=theirs)
    assert outcome.action == "pending"
    assert outcome.detail == "review_variant_line_word"


def test_an_equal_barcode_is_never_blocked_by_a_line_word():
    # 0e.2b: the guard applies only to pairs that are NOT equal-barcode.
    ours = _row("own", "Cetaphil Sun SPF 50+ Light Gel 50ml", brand="cetaphil")
    theirs = _row("offer", "Cetaphil SPF 50 Sun Gel 50ml", brand="cetaphil")
    match = _match(ours_barcode=CEREVE, theirs_barcode=CEREVE)
    outcome = apply_rules(match, own_variant=ours, offer=theirs)
    assert outcome.action == "accept"


# --- 0e.2c unsized large gap -----------------------------------------------

def _counts(offer_id="offer-1", offer_candidates=1, name_candidates=1):
    """The store candidate counts the unsized rule needs.

    ``size_not_stated_name_match`` only fires when exactly ONE own variant shares
    the canonical name, so the test must supply that universe explicitly.
    """
    from product_intel.matching import exact_name_key

    key = exact_name_key(_row("own", "placeholder"))
    return {
        "offer_candidates": {offer_id: offer_candidates},
        "family_candidates": {},
        "name_candidates": {key: name_candidates},
    }


def _unsized_counts(ours, **kwargs):
    from product_intel.matching import exact_name_key

    counts = _counts(**kwargs)
    counts["name_candidates"] = {exact_name_key(ours): 1}
    return counts


def test_unsized_match_beyond_40_percent_is_held():
    ours = _row("own", "Cosrx Salicylic Acid Daily Gentle Cleanser 150ml", brand="cosrx", price=5000.0)
    theirs = _row("offer", "COSRX Salicylic Acid Daily Gentle Cleanser", brand="cosrx", price=1900.0)
    theirs["size_value"] = None
    theirs["size_unit"] = None
    theirs["size_text"] = None
    outcome = apply_rules(
        _match(), own_variant=ours, offer=theirs, store_candidates=_unsized_counts(ours)
    )
    assert outcome.action == "pending"
    assert outcome.detail == "review_unsized_large_gap"


def test_unsized_match_below_40_percent_still_matches():
    ours = _row("own", "Cosrx Salicylic Acid Daily Gentle Cleanser 150ml", brand="cosrx", price=5000.0)
    theirs = _row("offer", "COSRX Salicylic Acid Daily Gentle Cleanser", brand="cosrx", price=4000.0)
    theirs["size_value"] = None
    theirs["size_unit"] = None
    theirs["size_text"] = None
    outcome = apply_rules(
        _match(), own_variant=ours, offer=theirs, store_candidates=_unsized_counts(ours)
    )
    assert outcome.action == "accept"


def test_the_unsized_threshold_is_forty_percent():
    assert LARGE_GAP_PCT == 40.0


# --- 0e.2d name-only large gap ---------------------------------------------

def test_name_only_match_beyond_60_percent_is_held():
    ours = _row("own", "Olay Natural Aura 7 In One Night Nourishing Repair Cream 50g", brand="olay", price=1000.0)
    theirs = _row("offer", "Olay Night Cream Natural Aura Nourishing Repair Cream 50g", brand="olay", price=1735.0)
    outcome = apply_rules(_match(), own_variant=ours, offer=theirs)
    assert outcome.action == "pending"
    assert outcome.detail == "review_large_gap_name_only"


def test_name_only_match_between_40_and_60_percent_is_not_held_by_the_gap_rule():
    ours = _row("own", "Olay Natural Aura Nourishing Repair Cream 50g", brand="olay", price=1000.0)
    theirs = _row("offer", "Olay Natural Aura Nourishing Repair Cream 50g", brand="olay", price=1500.0)
    outcome = apply_rules(_match(), own_variant=ours, offer=theirs)
    assert outcome.detail != "review_large_gap_name_only"


def test_a_barcode_equal_pair_is_never_held_by_the_gap_rule():
    ours = _row("own", "Olay Night Cream 50g", brand="olay", price=1000.0)
    theirs = _row("offer", "Olay Night Cream 50g", brand="olay", price=3000.0)
    match = _match(ours_barcode=CEREVE, theirs_barcode=CEREVE)
    outcome = apply_rules(match, own_variant=ours, offer=theirs)
    assert outcome.action == "accept"


def test_the_name_only_threshold_is_sixty_percent():
    assert NAME_ONLY_GAP_PCT == 60.0


# --- guard invariants -------------------------------------------------------

def test_no_guard_can_turn_an_accept_into_a_rejection():
    ours = _row("own", "Nivea Black and White Invisible fresh 72h Anti Perspirant 50ml")
    theirs = _row("offer", "Nivea Black & White Invisible Fresh 48H Anti Perspirant 50ml")
    outcome = apply_rules(_match(), own_variant=ours, offer=theirs)
    assert outcome.action in ("pending", "accept", "none")
    assert outcome.action != "reject"


def test_a_human_decision_is_never_guarded():
    from product_intel.auto_rules import NO_CHANGE

    ours = _row("own", "Mielle Light Oil 59ml", brand="mielle")
    theirs = _row("offer", "Mielle Oil 59ml", brand="mielle")
    match = _match()
    match["reviewed_by"] = "11111111-1111-1111-1111-111111111111"
    assert apply_rules(match, own_variant=ours, offer=theirs) is NO_CHANGE
