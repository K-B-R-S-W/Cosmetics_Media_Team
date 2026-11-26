from __future__ import annotations

import json
from pathlib import Path

from product_intel.extract.shopify import read_feed, read_own_barcodes
from product_intel.models import StoreConfig
from product_intel.polite_http import PoliteHttp
from tests.product_intel_fake_http import FakeResponse, FakeSession

FIXTURES = Path(__file__).with_name("fixtures") / "product_intel"


def _store(**overrides) -> StoreConfig:
    values = {
        "id": "store-own",
        "domain": "cosmetics.lk",
        "display_name": "Cosmetics.lk",
        "is_own": True,
        "platform": "shopify",
        "extraction_route": "shopify_feed_country_lk",
        "base_url": "https://u71ajc-11.myshopify.com",
        "feed_origin": "https://u71ajc-11.myshopify.com",
        "brand_source": "vendor",
        "stock_source": "country_lk_feed",
    }
    values.update(overrides)
    return StoreConfig(**values)


def _feed_router(payload: dict, *, seen: list[str] | None = None):
    body = json.dumps(payload).encode("utf-8")

    def router(url):
        if seen is not None:
            seen.append(url)
        return FakeResponse(
            status_code=200,
            body=body,
            headers={"content-type": "application/json"},
        )

    return router


def test_feed_paginates_until_a_short_page_and_keeps_every_variant():
    payload = json.loads((FIXTURES / "shopify_products_page.json").read_text(encoding="utf-8"))
    seen: list[str] = []
    client = PoliteHttp(
        session=FakeSession(_feed_router(payload, seen=seen)),
        robots_enabled=False,
        min_interval_sec=0,
    )
    result = read_feed(client, _store(), country="LK")
    assert result.status == "complete"
    assert result.pages_read == 1
    assert result.records_read == 7
    assert len(result.offers) == 7
    assert len(result.own_products) == 2
    assert any("country=LK" in url for url in seen)

    keune = [row for row in result.offers if row["external_product_id"] == "9001"]
    assert len(keune) == 6
    assert len({row["variant_key"] for row in keune}) == 6
    first = keune[0]
    assert first["size_value"] == 60.0
    assert first["size_unit"] == "ml"
    assert first["regular_price_text"] == "4000.0"
    assert first["sale_price_text"] == "3500.0"
    assert first["effective_price_lkr"] == 3500.0
    assert first["gtin"] == "8901234567890"
    assert first["stock_state"] == "in_stock"
    assert first["stock_source"] == "country_lk_feed"
    assert keune[1]["stock_state"] == "out_of_stock"


def test_a_gtin_in_the_sku_is_used_when_the_feed_barcode_is_empty():
    payload = {
        "products": [
            {
                "id": 1,
                "handle": "garnier-wash",
                "title": "Garnier Vitamin C Clarifying Wash 200ml",
                "vendor": "Garnier",
                "variants": [
                    {
                        "id": 10,
                        "title": "Default Title",
                        "sku": "6971764150611",
                        "price": "4270.00",
                        "compare_at_price": None,
                        "available": True,
                        "barcode": None,
                    }
                ],
            }
        ]
    }
    client = PoliteHttp(
        session=FakeSession(_feed_router(payload)),
        robots_enabled=False,
        min_interval_sec=0,
    )
    result = read_feed(client, _store(is_own=False, domain="shop.test", base_url="https://shop.test", feed_origin=None))
    row = result.offers[0]
    assert row["gtin"] == "6971764150611"
    assert row["barcode_raw"] == "6971764150611"
    assert row["sku"] == "6971764150611"


def test_an_ordinary_sku_is_never_mistaken_for_a_barcode():
    payload = {
        "products": [
            {
                "id": 2,
                "handle": "keune",
                "title": "Keune Tinta Color 60ml",
                "vendor": "Keune",
                "variants": [
                    {
                        "id": 20,
                        "title": "6.0 Dark Blonde",
                        "sku": "CE18_1",
                        "price": "3500.00",
                        "compare_at_price": None,
                        "available": True,
                        "barcode": "",
                    }
                ],
            }
        ]
    }
    client = PoliteHttp(
        session=FakeSession(_feed_router(payload)),
        robots_enabled=False,
        min_interval_sec=0,
    )
    result = read_feed(client, _store(is_own=False, domain="shop.test", base_url="https://shop.test", feed_origin=None))
    row = result.offers[0]
    assert row["gtin"] is None
    assert row["barcode_raw"] is None
    assert row["sku"] == "CE18_1"


def test_feed_reads_a_second_page_when_the_first_is_full():
    first_page = {
        "products": [
            {
                "id": index,
                "handle": f"product-{index}",
                "title": f"Product {index} 100ml",
                "vendor": "Brand",
                "variants": [
                    {
                        "id": index * 10,
                        "title": "Default Title",
                        "sku": f"SKU{index}",
                        "price": "1000.00",
                        "compare_at_price": None,
                        "available": True,
                        "barcode": "",
                    }
                ],
            }
            for index in range(250)
        ]
    }
    second_page = {
        "products": [
            {
                "id": 999,
                "handle": "last-product",
                "title": "Last Product 50ml",
                "vendor": "Brand",
                "variants": [
                    {
                        "id": 9990,
                        "title": "Default Title",
                        "sku": "SKU999",
                        "price": "500.00",
                        "compare_at_price": None,
                        "available": True,
                        "barcode": "",
                    }
                ],
            }
        ]
    }

    def router(url):
        payload = second_page if "page=2" in url else first_page
        return FakeResponse(
            status_code=200,
            body=json.dumps(payload).encode("utf-8"),
            headers={"content-type": "application/json"},
        )

    client = PoliteHttp(session=FakeSession(router), robots_enabled=False, min_interval_sec=0)
    result = read_feed(client, _store(is_own=False, domain="shop.test", base_url="https://shop.test", feed_origin=None))
    assert result.status == "complete"
    assert result.pages_read == 2
    assert result.records_read == 251


def test_feed_stops_on_403_as_blocked():
    client = PoliteHttp(
        session=FakeSession(lambda url: FakeResponse(status_code=403, body=b"")),
        robots_enabled=False,
        min_interval_sec=0,
    )
    result = read_feed(client, _store())
    assert result.status == "blocked"
    assert result.http_status == 403


def test_feed_stop_request_is_partial_without_fetching():
    client = PoliteHttp(
        session=FakeSession(lambda url: FakeResponse(status_code=200, body=b'{"products":[]}')),
        robots_enabled=False,
        min_interval_sec=0,
    )
    result = read_feed(client, _store(), stop_requested=lambda: True)
    assert result.status == "partial"
    assert result.pages_attempted == 0


def test_own_barcode_backfill_reads_product_js_and_counts_valid_gtins():
    def router(url):
        if "keune-tinta-color.js" in url:
            return FakeResponse(
                status_code=200,
                body=json.dumps(
                    {
                        "variants": [
                            {"id": 1, "barcode": "8901234567890", "available": True, "price": "3500.00"},
                            {"id": 2, "barcode": "not-a-barcode", "available": False, "price": "3500.00"},
                        ]
                    }
                ).encode("utf-8"),
            )
        return FakeResponse(status_code=404, body=b"")

    client = PoliteHttp(session=FakeSession(router), robots_enabled=False, min_interval_sec=0)
    result = read_own_barcodes(client, _store(), ["keune-tinta-color"])
    assert result["stats"]["probed"] == 1
    assert result["stats"]["filled"] == 2
    assert result["stats"]["valid_gtin"] == 1
    assert result["variants"]["1"]["gtin"] == "8901234567890"
    assert result["variants"]["2"]["gtin"] is None
