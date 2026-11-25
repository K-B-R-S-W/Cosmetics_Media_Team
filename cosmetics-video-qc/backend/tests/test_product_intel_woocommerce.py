from __future__ import annotations

import json
from pathlib import Path

from product_intel.extract.woocommerce import read_store
from product_intel.models import StoreConfig
from product_intel.polite_http import PoliteHttp
from tests.product_intel_fake_http import FakeResponse, FakeSession

FIXTURES = Path(__file__).with_name("fixtures") / "product_intel"


def _store(**overrides) -> StoreConfig:
    values = {
        "id": "store-woo",
        "domain": "realcosmetics.lk",
        "display_name": "Real Cosmetics",
        "is_own": False,
        "platform": "woocommerce",
        "extraction_route": "woo_store_api",
        "base_url": "https://realcosmetics.lk",
        "brand_source": "brand_taxonomy",
        "stock_source": "feed",
    }
    values.update(overrides)
    return StoreConfig(**values)


def _page():
    return json.loads((FIXTURES / "woo_products_page.json").read_text(encoding="utf-8"))


def _variations():
    return json.loads((FIXTURES / "woo_variations.json").read_text(encoding="utf-8"))


def test_store_api_complete_when_records_equal_x_wp_total_and_reads_variables():
    variations = _variations()

    def router(url):
        if "/products/601" in url:
            return FakeResponse(status_code=200, body=json.dumps(variations["601"]).encode("utf-8"))
        if "/products/602" in url:
            return FakeResponse(status_code=200, body=json.dumps(variations["602"]).encode("utf-8"))
        return FakeResponse(
            status_code=200,
            body=json.dumps(_page()).encode("utf-8"),
            headers={"x-wp-total": "2", "x-wp-totalpages": "1"},
        )

    client = PoliteHttp(session=FakeSession(router), robots_enabled=False, min_interval_sec=0)
    result = read_store(client, _store())
    assert result.status == "complete"
    assert result.expected_records == 2
    assert result.records_read == 3
    assert result.price_parse_rate == 100.0
    assert len(result.offers) == 3

    simple = next(row for row in result.offers if row["external_product_id"] == "501")
    assert simple["gtin"] == "8901234567890"
    assert simple["stock_state"] == "in_stock"
    assert simple["size_value"] == 454.0
    assert simple["size_unit"] == "g"

    variant = next(row for row in result.offers if row["external_variant_id"] == "601")
    assert variant["variant_text"] == "Colour: 6.0 Dark Blonde"
    assert variant["regular_price_text"] == "4000.0"
    assert variant["sale_price_text"] == "3500.0"
    assert variant["effective_price_lkr"] == 3500.0
    assert variant["size_value"] == 60.0
    assert variant["stock_state"] == "in_stock"

    out = next(row for row in result.offers if row["external_variant_id"] == "602")
    assert out["stock_state"] == "out_of_stock"


def test_missing_x_wp_total_is_partial_not_complete():
    def router(url):
        return FakeResponse(
            status_code=200,
            body=json.dumps([_page()[0]]).encode("utf-8"),
            headers={"x-wp-totalpages": "1"},
        )

    client = PoliteHttp(session=FakeSession(router), robots_enabled=False, min_interval_sec=0)
    result = read_store(client, _store())
    assert result.expected_records is None
    assert result.status == "partial"


def test_a_failed_variation_read_makes_the_store_partial():
    variations = _variations()

    def router(url):
        if "/products/601" in url:
            return FakeResponse(status_code=200, body=json.dumps(variations["601"]).encode("utf-8"))
        if "/products/602" in url:
            return FakeResponse(status_code=404, body=b"not found")
        return FakeResponse(
            status_code=200,
            body=json.dumps(_page()).encode("utf-8"),
            headers={"x-wp-total": "2", "x-wp-totalpages": "1"},
        )

    client = PoliteHttp(session=FakeSession(router), robots_enabled=False, min_interval_sec=0)
    result = read_store(client, _store())
    assert result.status == "partial"
    assert any(error["class"] == "http_404" for error in result.errors)
    assert not any(row["external_variant_id"] == "602" for row in result.offers)


def test_non_lkr_offer_keeps_its_currency_but_not_a_lkr_price():
    page = _page()
    page[0]["prices"]["currency_code"] = "USD"
    page[0]["prices"]["currency_minor_unit"] = 2

    def router(url):
        return FakeResponse(
            status_code=200,
            body=json.dumps([page[0]]).encode("utf-8"),
            headers={"x-wp-total": "1", "x-wp-totalpages": "1"},
        )

    client = PoliteHttp(session=FakeSession(router), robots_enabled=False, min_interval_sec=0)
    result = read_store(client, _store())
    row = result.offers[0]
    assert row["currency"] == "USD"
    assert row["price_lkr"] is None
    assert row["effective_price_lkr"] is None
