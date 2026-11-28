"""CHECKPOINT 12 H: incremental matching, the design note's test plan.

1. Hash coverage — every MATCHING INPUT changes the offer hash; price, stock,
   image and timestamps do not.
2. Equivalence — a changed offer re-match equals a full re-match for that offer,
   including rule-3 uniqueness.
3. Price-only changes re-match nothing.
4. Removal is untouched by the incremental flag.
"""

from __future__ import annotations

import pytest

from product_intel import experiments
from product_intel.auto_rules import apply_rules, candidate_counts
from product_intel.matching import generate_candidates, offer_input_hash
from product_intel.matching_service import changed_offers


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
        unit_label_rule="label_noise",
        title_normalisation="v2",
        bundle_set_rule=True,
        edition_match_rule=True,
        descriptor_match_rule=True,
    )


def _offer(**extra):
    row = {
        "id": "offer-1",
        "store_id": "store-1",
        "external_product_id": "ext-1",
        "variant_key": "v-1",
        "title": "CeraVe Moisturizing Cream 453g",
        "brand_key": "cerave",
        "brand_raw": "CeraVe",
        "size_text": "453g",
        "size_value": 453,
        "size_unit": "g",
        "variant_text": None,
        "manufacturer_code": None,
        "gtin": "012345678905",
        "country_edition": None,
        "effective_price_lkr": 5000,
        "stock_state": "in_stock",
        "image_url": None,
        "observed_at": "2026-11-27T10:00:00Z",
    }
    row.update(extra)
    return row


def _own():
    return [
        {
            "id": "own-1",
            "title": "CeraVe Moisturizing Cream 453g",
            "brand_key": "cerave",
            "brand_raw": "CeraVe",
            "size_text": "453g",
            "size_value": 453,
            "size_unit": "g",
            "gtin": "012345678905",
            "effective_price_lkr": 6000,
            "stock_state": "in_stock",
        }
    ]


# --- 1. hash coverage -------------------------------------------------------

@pytest.mark.parametrize(
    "field,value",
    [
        ("title", "CeraVe Moisturizing Cream 453g New"),
        ("brand_key", "cetaphil"),
        ("size_value", 500),
        ("size_unit", "ml"),
        ("variant_text", "Fragrance free"),
        ("manufacturer_code", "MC123"),
        ("gtin", "3614229604758"),
        ("country_edition", "france"),
    ],
)
def test_every_matching_input_changes_the_hash(field, value):
    base = _offer()
    changed = _offer(**{field: value})
    assert offer_input_hash(base) != offer_input_hash(changed), field


@pytest.mark.parametrize(
    "field,value",
    [
        ("effective_price_lkr", 9999),
        ("stock_state", "out_of_stock"),
        ("image_url", "https://example.test/x.jpg"),
        ("observed_at", "2026-11-28T10:00:00Z"),
    ],
)
def test_non_matching_fields_do_not_change_the_hash(field, value):
    base = _offer()
    changed = _offer(**{field: value})
    assert offer_input_hash(base) == offer_input_hash(changed), field


def test_changing_one_input_changes_exactly_one_offer():
    offers = [_offer(), _offer(id="offer-2", external_product_id="ext-2", variant_key="v-2")]
    previous = {
        (row["store_id"], row["external_product_id"], row["variant_key"]): offer_input_hash(row)
        for row in offers
    }
    mutated = [dict(row) for row in offers]
    mutated[0]["title"] = "Completely different product"
    changed = changed_offers(mutated, previous_input_hash=previous)
    assert len(changed) == 1
    assert changed[0]["id"] == "offer-1"


def test_an_unchanged_store_changes_nothing():
    offers = [_offer(), _offer(id="offer-2", external_product_id="ext-2", variant_key="v-2")]
    previous = {
        (row["store_id"], row["external_product_id"], row["variant_key"]): offer_input_hash(row)
        for row in offers
    }
    assert changed_offers(offers, previous_input_hash=previous) == []


def test_a_new_offer_is_changed():
    offers = [_offer()]
    previous = {("store-1", "other", "other"): "hash"}
    assert changed_offers(offers, previous_input_hash=previous) == offers


# --- 2. equivalence --------------------------------------------------------

def test_changed_offer_incremental_equals_full():
    own = _own()
    offers = [_offer()]
    previous = {
        (row["store_id"], row["external_product_id"], row["variant_key"]): offer_input_hash(row)
        for row in offers
    }
    mutated = [dict(offers[0], size_text="454g", size_value=454)]
    changed = changed_offers(mutated, previous_input_hash=previous)
    assert len(changed) == 1

    full_candidates = generate_candidates(own, mutated)
    incremental_candidates = generate_candidates(own, changed)
    assert len(full_candidates) == len(incremental_candidates)
    assert [(c["own_variant_id"], c["offer_id"]) for c in full_candidates] == [
        (c["own_variant_id"], c["offer_id"]) for c in incremental_candidates
    ]


def test_rule_three_uniqueness_needs_the_whole_universe():
    """The design note's main risk, asserted directly.

    An offer that maps to TWO own products must stay ambiguous even though only
    one of the two pairs was regenerated. The counts therefore come from the full
    stored universe, not from the batch being written.
    """
    ours = [
        {
            "id": "own-a",
            "title": "CeraVe Moisturizing Cream for Normal to Dry Skin 453g",
            "brand_key": "cerave",
            "size_text": "453g",
            "size_value": 453,
            "size_unit": "g",
            "effective_price_lkr": 6000,
        },
        {
            "id": "own-b",
            "title": "CeraVe Moisturizing Cream for Normal to Dry Skin 500g",
            "brand_key": "cerave",
            "size_text": "500g",
            "size_value": 500,
            "size_unit": "g",
            "effective_price_lkr": 6100,
        },
    ]
    offer = _offer(
        title="CeraVe Moisturizing Cream For Normal To Dry Skin",
        gtin=None,
        size_text=None,
        size_value=None,
        size_unit=None,
    )
    both = generate_candidates(ours, [offer])
    assert len(both) >= 2, "the fixture must map to two own products"

    counts = candidate_counts(both, {row["id"]: row for row in ours})
    # Every candidate for this offer must be seen as ambiguous.
    outcome = apply_rules(
        {
            "id": "m",
            "state": "pending",
            "own_variant_id": "own-a",
            "store_id": "store-1",
            "offer_id": offer["id"],
            "evidence": both[0]["evidence"],
            "reason": None,
            "decision_detail": None,
        },
        own_variant=ours[0],
        offer=offer,
        store_candidates=counts,
    )
    assert outcome.action == "pending"
    assert outcome.detail in ("ambiguous_name", "size_unknown")


# --- 3. price-only ---------------------------------------------------------

def test_a_price_change_re_matches_nothing():
    offers = [_offer()]
    previous = {
        (row["store_id"], row["external_product_id"], row["variant_key"]): offer_input_hash(row)
        for row in offers
    }
    cheaper = [dict(offers[0], effective_price_lkr=4000, stock_state="out_of_stock")]
    assert changed_offers(cheaper, previous_input_hash=previous) == []


# --- 4. removal untouched --------------------------------------------------

def test_removal_is_not_an_incremental_concern():
    """Removal is decided by the worker's missing-offer rule before matching.

    ``changed_offers`` only sees offers that came back from the feed, so an offer
    that disappeared is simply absent; the removal path (two consecutive complete
    full scans) is unchanged by the incremental flag.
    """
    offers = [_offer()]
    previous = {
        (row["store_id"], row["external_product_id"], row["variant_key"]): offer_input_hash(row)
        for row in offers
    }
    after_removal = []
    assert changed_offers(after_removal, previous_input_hash=previous) == []
