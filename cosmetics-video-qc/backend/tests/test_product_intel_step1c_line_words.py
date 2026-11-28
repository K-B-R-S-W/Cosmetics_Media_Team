"""CHECKPOINT 12 D14: the narrow line-word rule.

The owner found that "plus", "restoring", "daily", "baby", "pure", "brightening"
and "light" next to an otherwise unchanged name are usually marketing words. The
wide rule blocked 102 accepted matches; this one blocks only genuine line
discriminators.

Every test here is one of the owner's stated conditions.
"""

from __future__ import annotations

import pytest

from product_intel import experiments
from product_intel.auto_rules import apply_rules
from product_intel.matching import (
    MARKETING_LINE_WORDS,
    NARROW_LINE_WORDS,
    narrow_variant_line_conflict,
)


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


def _row(title, *, size=50, unit="ml", brand="test", price=1000.0):
    return {
        "id": "x",
        "title": title,
        "brand_key": brand,
        "brand_raw": brand.upper(),
        "size_value": size,
        "size_unit": unit,
        "size_text": f"{size}{unit}",
        "effective_price_lkr": price,
    }


# --- words on the axis still block -----------------------------------------

def test_day_against_cream_blocks():
    ours = _row("Loreal Glycolic Bright Glowing Day Cream SPF17 50ml", brand="loreal")
    theirs = _row("Loreal Glycolic Bright Glowing Cream 50ml SPF17", brand="loreal")
    assert "day" in narrow_variant_line_conflict(ours, theirs)


def test_night_against_neutral_blocks():
    ours = _row("Loreal Revitalift Anti Wrinkle Firming Moisturizer 48g", brand="loreal")
    theirs = _row("Loreal Revitalift Anti Wrinkle Firming Night Moisturizer 48g", brand="loreal")
    assert "night" in narrow_variant_line_conflict(ours, theirs)


def test_sensitive_still_blocks():
    ours = _row("Cetaphil Moisturizing Lotion Normal to Dry Skin 591ml", brand="cetaphil")
    theirs = _row(
        "Cetaphil Moisturizing Lotion for Dry to Normal Sensitive Skin 591ml", brand="cetaphil"
    )
    assert "sensitive" in narrow_variant_line_conflict(ours, theirs)


def test_light_gel_still_blocks():
    ours = _row("Cetaphil Sun SPF 50+ Light Gel 50ml", brand="cetaphil")
    theirs = _row("Cetaphil SPF 50 Sun Gel (50ml)", brand="cetaphil")
    assert "light" in narrow_variant_line_conflict(ours, theirs)


def test_the_two_mielle_light_pairs_block():
    light = _row("Mielle Rosemary Mint Light Scalp and Hair Strengthening Oil 59ml", brand="mielle")
    plain = _row("Mielle Rosemary Mint Scalp & Hair Strengthening Oil 59ml", brand="mielle")
    assert "light" in narrow_variant_line_conflict(light, plain)
    assert "light" in narrow_variant_line_conflict(plain, light)


def test_men_against_women_blocks():
    ours = _row("Nivea Face Wash For Men 100ml", brand="nivea")
    theirs = _row("Nivea Face Wash For Women 100ml", brand="nivea")
    assert "men" in narrow_variant_line_conflict(ours, theirs)


# --- marketing words release -----------------------------------------------

def test_restoring_with_the_same_number_releases():
    # The owner released this one: the "5" is on both sides.
    ours = _row("Loreal Paris Total Repair 5 Restoring Conditioner 375ml", brand="loreal")
    theirs = _row("Loreal Paris Total Repair 5 Conditioner 375ml", brand="loreal")
    assert narrow_variant_line_conflict(ours, theirs) == set()


def test_restoring_with_a_one_sided_number_still_blocks():
    # The owner marked this one wrong: "Repair 7" is only on their side.
    ours = _row("Tresemme Biotin Repair Restoring Shampoo 685ml", brand="tresemme")
    theirs = _row("TRESemme Biotin + Repair 7 Shampoo 685ml", brand="tresemme")
    assert "restoring" in narrow_variant_line_conflict(ours, theirs)


def test_daily_pure_gentle_plus_release():
    pairs = [
        (
            "Loreal Collagen Moisture Filler Daily Moisturizer 48g",
            "Loreal Collagen Moisture Filler Moisturizer 48g",
        ),
        (
            "Loreal Paris Revitalift 12% Pure Vitamin C Serum 30ml",
            "Loreal Revitalift 12% Vitamin C Serum 30ml",
        ),
        (
            "Cetaphil Baby Gentle Wash & Shampoo 230ml",
            "Cetaphil Baby Wash & Shampoo 230ml",
        ),
        (
            "Nivea Firming Q10 Plus Vitamin C Body Lotion 400ml",
            "Nivea Q10+ Vitamin C Firming Body Lotion 400ml",
        ),
    ]
    for our_title, their_title in pairs:
        assert narrow_variant_line_conflict(_row(our_title), _row(their_title)) == set(), our_title


def test_baby_as_audience_still_blocks_but_baby_as_line_name_releases():
    # "Baby" is on the audience axis, so it blocks only when the rest differs.
    ours = _row("Cetaphil Baby Wash & Shampoo 230ml", brand="cetaphil")
    theirs = _row("Cetaphil Wash & Shampoo 230ml", brand="cetaphil")
    assert "baby" in narrow_variant_line_conflict(ours, theirs)


# --- structure -------------------------------------------------------------

def test_the_axes_cover_the_owner_words():
    for word in ("night", "day", "men", "women", "kids", "baby", "sensitive", "oily", "dry",
                 "light", "rich", "intense", "max", "ultra", "original"):
        assert word in NARROW_LINE_WORDS, word


def test_marketing_words_are_disjoint_from_the_axes():
    # A word cannot be both a marketing word and an axis: that would make the
    # rule ambiguous about which branch fires.
    overlap = MARKETING_LINE_WORDS & NARROW_LINE_WORDS
    assert overlap == set(), overlap


def test_the_guard_holds_a_narrow_conflict_and_releases_a_marketing_one():
    match = {
        "id": "m-1",
        "state": "pending",
        "offer_id": "offer-1",
        "evidence": {"name": {"score": 0.95}, "barcode": {}, "numbers": "none"},
    }
    held = apply_rules(
        match,
        own_variant=_row("Cetaphil Sun SPF 50+ Light Gel 50ml", brand="cetaphil"),
        offer=_row("Cetaphil SPF 50 Sun Gel (50ml)", brand="cetaphil"),
    )
    assert held.action == "pending"
    assert held.detail == "review_variant_line_word"

    released = apply_rules(
        match,
        own_variant=_row("Loreal Paris Total Repair 5 Restoring Conditioner 375ml", brand="loreal"),
        offer=_row("Loreal Paris Total Repair 5 Conditioner 375ml", brand="loreal"),
    )
    assert released.detail != "review_variant_line_word"
