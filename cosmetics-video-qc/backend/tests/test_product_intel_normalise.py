from __future__ import annotations

from product_intel.normalise import (
    brand_key,
    clean_text,
    forms_conflict,
    gtin_from_sku,
    effective_price,
    exclusion_reason,
    infer_brand_raw,
    parse_edition,
    parse_sizes,
    primary_size,
    size_matches,
    stock_state,
    title_features,
    unit_price_lkr,
    valid_gtin,
)


def test_clean_text_decodes_entities_and_collapses_whitespace():
    assert clean_text("Aveeno Baby Wash &#038; Shampoo 236ml") == "Aveeno Baby Wash & Shampoo 236ml"
    assert clean_text("Burt&#8217;s Bees  Lip Balm") == "Burt's Bees Lip Balm"
    assert clean_text(None) == ""
    assert clean_text("EOS Body Lotion &#8211; Coconut Waters") == "EOS Body Lotion – Coconut Waters"


def test_product_forms_distinguish_cleanser_from_lotion():
    assert forms_conflict("CeraVe Brightening Vitamin C Cleanser 237ml", "CeraVe Brightening Vitamin C Lotion 236ml") is True
    assert forms_conflict("CeraVe Hydrating Cleanser 236ml", "Cerave Hydrating Cleanser 236ml") is False
    assert forms_conflict("CeraVe Cleanser 236ml", "Unknown Title 236ml") is False


def test_gtin_check_digit_accepts_only_valid_lengths_and_checksums():
    assert valid_gtin("8901234567890") == "8901234567890"
    assert valid_gtin("12345670") == "12345670"
    assert valid_gtin("8901234567891") is None
    assert valid_gtin("12345") is None
    assert valid_gtin("") is None


def test_gtin_is_taken_from_an_sku_only_when_the_checksum_is_valid():
    assert gtin_from_sku("6971764150611") == "6971764150611"
    assert gtin_from_sku("8859803506729") == "8859803506729"
    assert gtin_from_sku("CE18_1") is None
    assert gtin_from_sku("3600524524261") is None  # published SKU with a failing check digit
    assert gtin_from_sku("") is None


def test_sizes_include_volume_weight_and_count_units():
    assert primary_size(parse_sizes("CeraVe SA Cleanser 473ml")) == {
        "unit": "ml",
        "value": 473.0,
        "text": "473ml",
    }
    assert primary_size(parse_sizes("Shampoo 1L"))["value"] == 1000.0
    assert primary_size(parse_sizes("Cream 50 g"))["value"] == 50.0
    assert primary_size(parse_sizes("24 Patches"))["unit"] == "count"
    assert primary_size(parse_sizes("2 x 50ml"))["value"] == 100.0


def test_size_matching_is_tolerant_but_never_ignores_a_real_difference():
    assert size_matches(parse_sizes("50ml"), parse_sizes("50 ml")) is True
    assert size_matches(parse_sizes("50ml"), parse_sizes("100ml")) is False
    assert size_matches(parse_sizes("50ml"), []) is None


def test_unit_price_is_per_100_ml_or_100_g_and_dashes_for_counts():
    size = primary_size(parse_sizes("473ml"))
    assert unit_price_lkr(15950, size) == 3372.09
    count = primary_size(parse_sizes("24 Patches"))
    assert unit_price_lkr(2400, count) is None


def test_edition_is_read_from_the_title_end_or_parentheses():
    assert parse_edition("Shampoo 400ml Canada") == "canada"
    assert parse_edition("Serum (Korea)") == "korea"
    assert parse_edition("Korean Serum") is None
    assert parse_edition("Shampoo 400ml") is None


def test_brand_alias_and_title_derivation():
    assert brand_key("L'Oréal Paris") == "loreal"
    assert brand_key("L’Oreal Professionnel") == "loreal"
    assert brand_key("beauty") == ""
    assert infer_brand_raw("CeraVe SA Cleanser 473ml", "beauty harbour", store_label="Beauty Harbour").lower() == "cerave"
    assert infer_brand_raw("Some New Serum 30ml", None).lower() == "some"


def test_exclusions_cover_bundle_zero_non_product_and_currency():
    rules = [
        {"rule_type": "sku_prefix", "pattern": "BU", "reason": "Bundle SKU"},
        {"rule_type": "title_regex", "pattern": r"\bset\b", "reason": "Bundle-like title"},
        {"rule_type": "zero_price", "reason": "Zero or missing price"},
        {"rule_type": "non_product", "pattern": "consultation", "reason": "Non-product item"},
        {"rule_type": "non_lkr", "reason": "Currency other than LKR"},
    ]
    assert exclusion_reason({"sku": "BU100", "title": "X", "effective_price_lkr": 10}, rules) == "Bundle SKU"
    assert exclusion_reason({"sku": "X", "title": "Gift Set", "effective_price_lkr": 10}, rules) == "Bundle-like title"
    assert exclusion_reason({"sku": "X", "title": "X", "effective_price_lkr": 0}, rules) == "Zero or missing price"
    assert exclusion_reason({"sku": "X", "title": "Beauty Consultation", "effective_price_lkr": 10}, rules) == "Non-product item"
    assert exclusion_reason({"sku": "X", "title": "X", "effective_price_lkr": 10, "currency": "USD"}, rules) == "Currency other than LKR"
    assert exclusion_reason({"sku": "X", "title": "X", "effective_price_lkr": 10, "currency": "LKR"}, rules) is None


def test_effective_price_prefers_a_positive_sale_price():
    assert effective_price(4000, 3500) == 3500
    assert effective_price(4000, None) == 4000
    assert effective_price(None, None) is None


def test_stock_state_never_turns_unknown_into_a_guess():
    assert stock_state(True) == "in_stock"
    assert stock_state(False) == "out_of_stock"
    assert stock_state(None) == "unknown"
    assert stock_state("true") == "unknown"


def test_title_features_remove_brand_size_and_stopwords():
    features = title_features("CeraVe SA Smoothing Cleanser 473ml", "CeraVe")
    assert "cerave" not in features["tokens"]
    assert features["sizes"][0]["value"] == 473.0
    assert "473" not in features["numbers"]
