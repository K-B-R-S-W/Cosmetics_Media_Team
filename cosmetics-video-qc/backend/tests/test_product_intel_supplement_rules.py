"""Supplement titles: strength is not pack size. Only for a company other than the original."""

from __future__ import annotations

import pytest

from config import company_profile
from product_intel import company_vocab, matching, matching_service, normalise


@pytest.fixture
def other(monkeypatch):
    monkeypatch.setenv("COMPANY_KEY", "other-co")
    monkeypatch.setattr(company_profile, "get_profile", lambda: {"name": "Other Co"})
    monkeypatch.setattr(company_vocab, "store_tokens", lambda: frozenset())


def _state(ours: str, theirs: str) -> str:
    own = {"id": "a", "title": ours, "brand_key": "x", "effective_price_lkr": 5000}
    offer = {"id": "b", "store_id": "s", "title": theirs, "brand_key": "x", "effective_price_lkr": 5200}
    candidate = matching.build_candidate(own, offer)
    if candidate is None:
        return "none"
    rows, _ = matching_service.apply_auto_rules_to_rows(
        [candidate], own_variants_by_id={"a": own}, offers_by_id={"b": offer}
    )
    return rows[0]["state"]


@pytest.mark.parametrize(
    "ours,theirs",
    [
        ("Vitamin C 500mg 60 Tablets", "Vitamin C 1000mg 60 Tablets"),
        ("Vitamin C 500mg 60 Tablets", "Vitamin C 500mg 120 Tablets"),
        ("Vitamin D3 1000IU 60 Capsules", "Vitamin D3 5000 IU 60 Capsules"),
        ("Biotin 10,000mcg 120 Softgels", "Biotin 5,000mcg 120 Softgels"),
        ("Gold Standard Whey 2lb Chocolate", "Gold Standard Whey 5lb Chocolate"),
        ("Gold Standard Whey 2lb Chocolate", "Gold Standard Whey 2lb Vanilla"),
        ("Kids Omega 3 50 Gummies", "Kids Omega 3 100 Gummies"),
        ("Marine Collagen 30 Sachets", "Marine Collagen 90 Sachets"),
    ],
)
def test_different_products_are_never_offered_as_a_match(other, ours, theirs):
    assert _state(ours, theirs) == "none"


@pytest.mark.parametrize(
    "ours,theirs",
    [
        ("Fish Oil 1000mg 400 Capsules", "Fish Oil 1000mg 400 Caps"),
        ("Fish Oil 1000mg 400 Capsules", "Fish Oil 1,000 mg 400s"),
        ("Super Collagen 250 Tablets", "Super Collagen 250 Tabs"),
        ("Cod Liver Oil 1000mg 200 Soft Capsules", "Cod Liver Oil 1000mg 200 Softgels"),
        ("Marine Collagen 180 Caplets", "Marine Collagen 180 Tablets"),
        ("Biotin 5000mcg 120 Softgels", "Biotin 5mg 120 Soft Gels"),
    ],
)
def test_the_same_product_written_differently_is_confirmed(other, ours, theirs):
    assert _state(ours, theirs) == "accepted"


def test_strength_on_one_side_only_waits_for_a_person(other):
    assert _state("Fish Oil 400 Capsules", "Fish Oil 1000mg 400 Capsules") != "accepted"


def test_pack_size_is_the_count_and_not_the_strength(other):
    assert [(s["value"], s["unit"]) for s in normalise.parse_sizes("Fish Oil 1000mg 400 Capsules")] == [(400.0, "count")]
    assert [(s["value"], s["unit"]) for s in normalise.parse_sizes("Whey 2lb")] == [(907.0, "g")]


@pytest.mark.parametrize("key", [None, "cosmetics"])
def test_the_original_company_keeps_the_generic_size_handling(monkeypatch, key):
    if key:
        monkeypatch.setenv("COMPANY_KEY", key)
    else:
        monkeypatch.delenv("COMPANY_KEY", raising=False)
    sizes = [(s["value"], s["unit"]) for s in normalise.parse_sizes("Fish Oil 1000mg 400 Capsules")]
    assert sizes == [(1.0, "g"), (400.0, "count")]
    assert normalise.parse_sizes("Whey 2lb") == []


def test_an_ingredient_named_on_one_side_only_waits_for_a_person(other):
    assert _state(
        "Super Collagen Vitamin C & Biotin 360 Caplets", "Super Collagen + Vitamin C 360 Tablets"
    ) != "accepted"


def test_the_edition_flag_is_not_written_to_the_matches_table(monkeypatch):
    from product_intel import repository

    seen = {}
    monkeypatch.setattr(repository, "bulk_upsert", lambda table, records, **_kw: seen.update(rows=records))
    repository.upsert_matches_bulk([{"id": "1", "state": "pending", "edition_tie": True}])
    assert seen["rows"] == [{"id": "1", "state": "pending"}]


def test_flavours_that_share_a_sku_are_kept_as_separate_offers():
    import json
    from types import SimpleNamespace

    from product_intel.extract.custom.generic import parse_auto

    nodes = [
        {"@type": "Product", "name": f"Whey 2kg - {flavour}", "sku": "51851",
         "offers": {"@type": "Offer", "price": "29000", "priceCurrency": "LKR"}}
        for flavour in ["Cookies N Cream", "White Choc Pistachio", "Cookies N Cream"]
    ]
    html = f'<script type="application/ld+json">{json.dumps(nodes)}</script>'
    store = SimpleNamespace(domain="shop.lk", display_name="Shop", brand_source="title_derived",
                            extraction_route="custom_generic")
    offers, priced = parse_auto(html, "https://shop.lk/shop/whey-2kg/", store)
    keys = [(o["external_product_id"], o["variant_key"]) for o in offers]
    assert priced and len(keys) == len(set(keys)) == 2


@pytest.mark.parametrize("raw,title,expected", [
    ("natures", "Nature's Way Fish Oil 1000mg 200 Capsules", "naturesway"),
    ("natures", "Nature's Bounty Milk Thistle 50 Softgels", "naturesbounty"),
    ("healthy", "Healthy Care Cod Liver Oil 200 Capsules", "healthycare"),
    ("swisse", "Swisse Ultiboost Magnesium", "swisse"),
    ("natures", "Natures Aid Zinc", "natures"),
])
def test_a_first_word_brand_is_completed_to_the_known_brand(other, raw, title, expected):
    from product_intel.known_brands import build_known_brands
    from product_intel.worker import _resolve_brand

    known = build_known_brands(
        [{"brand_key": key} for key in ["naturesway", "naturesbounty", "healthycare", "swisse"] for _ in range(5)]
    )
    assert _resolve_brand({"brand_raw": raw, "title": title}, known) == expected


def test_tablets_against_capsules_waits_for_a_person(other):
    assert _state("Ashwagandha 60 Tablets", "Ashwagandha 60 Caps") != "accepted"


def test_a_shop_named_after_a_brand_does_not_hide_that_brand(other, monkeypatch):
    monkeypatch.setattr(
        company_profile, "get_profile",
        lambda: {"name": "Other Co", "brand_catalog": ["Healthy Care", "Swisse"]},
    )
    tokens = company_vocab.shop_only_tokens(["healthycare.lk", "libertystore.lk"])
    assert "healthycare" not in tokens
    assert "libertystore" in tokens


def test_a_listing_that_does_not_state_its_pack_waits_for_a_person(other):
    assert _state("Vitamin C 500mg 320 Chewable Tablets", "Vitamin C 500mg") != "accepted"
