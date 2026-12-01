from __future__ import annotations

import json
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from product_intel.extract.shopify import read_feed, read_own_barcodes
from product_intel.models import StoreConfig
from product_intel.polite_http import (
    SHOPIFY_FEED_INTERVAL_DEFAULT_SEC,
    PoliteHttp,
    shopify_feed_interval_sec,
)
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


def test_read_feed_paces_the_feed_host_at_the_shopify_interval():
    payload = json.loads((FIXTURES / "shopify_products_page.json").read_text(encoding="utf-8"))
    client = PoliteHttp(
        session=FakeSession(_feed_router(payload)),
        robots_enabled=False,
        min_interval_sec=0,
    )
    read_feed(client, _store(), country="LK")
    assert client.host_interval_overrides["u71ajc-11.myshopify.com"] == shopify_feed_interval_sec()
    assert client.host_interval_overrides["u71ajc-11.myshopify.com"] == SHOPIFY_FEED_INTERVAL_DEFAULT_SEC


class _Clock:
    def __init__(self):
        self.now = 0.0
        self.sleeps = []

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.now += seconds


def test_a_sixteen_page_feed_completes_at_thirty_second_spacing():
    def router(url):
        page = int((parse_qs(urlsplit(url).query).get("page") or ["1"])[0])
        count = 250 if page < 16 else 1
        products = [
            {
                "id": page * 1000 + index,
                "handle": f"p{page}-{index}",
                "title": "Paced Product 100ml",
                "vendor": "Paced",
                "product_type": "Test",
                "variants": [
                    {
                        "id": page * 100_000 + index,
                        "title": "Default Title",
                        "price": "1000.00",
                        "compare_at_price": None,
                        "available": True,
                        "sku": None,
                        "barcode": None,
                    }
                ],
            }
            for index in range(count)
        ]
        return FakeResponse(
            status_code=200,
            body=json.dumps({"products": products}).encode("utf-8"),
            headers={"content-type": "application/json"},
        )

    clock = _Clock()
    client = PoliteHttp(
        session=FakeSession(router),
        robots_enabled=False,
        min_interval_sec=1.0,
        sleep=clock.sleep,
        clock=clock.monotonic,
        wall_clock=clock.monotonic,
    )
    result = read_feed(
        client,
        _store(
            is_own=False,
            domain="shop.test",
            base_url="https://shop.test",
            feed_origin=None,
        ),
    )
    assert result.status == "complete"
    assert result.pages_read == 16
    assert result.records_read == 15 * 250 + 1
    # Fifteen gaps between sixteen pages, each at the Shopify interval, and none
    # of it is 429 budget.
    assert sum(clock.sleeps) == 15 * SHOPIFY_FEED_INTERVAL_DEFAULT_SEC == 450.0
    assert client._rate_limit_wait == {}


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

# ---------------------------------------------------------------------------
# CHECKPOINT 17 — the picture, from the shapes a REAL feed uses.
#
# Every Shopify competitor stored zero image URLs while the non-Shopify stores were
# at ~100%. A live /products.json product has NO `image` key: it carries an `images`
# list, and each entry has `src` and `variant_ids`. These tests run against a fixture
# shaped like the real response (verified with one polite request to libertystore.lk),
# so a regression to the old product["image"]["src"] fails here instead of passing.
# ---------------------------------------------------------------------------

REAL_FEED = FIXTURES / "shopify_products_real_feed.json"


def _read_real_feed(*, is_own: bool = False):
    # `own_products` is only populated when the store IS ours, so a test that inspects
    # image_source_url must read the feed as the own store.
    payload = json.loads(REAL_FEED.read_text(encoding="utf-8"))
    client = PoliteHttp(
        session=FakeSession(_feed_router(payload)),
        robots_enabled=False,
        min_interval_sec=0,
    )
    return read_feed(
        client,
        _store(is_own=is_own, domain="shop.test", base_url="https://shop.test", feed_origin=None),
    )


def test_the_real_feed_shape_has_no_top_level_image_key():
    """Pins the fact the bug depended on, so the fixture cannot drift from reality."""
    payload = json.loads(REAL_FEED.read_text(encoding="utf-8"))
    for product in payload["products"]:
        if str(product.get("handle")) == "odd-shapes":
            continue
        assert "image" not in product, f"{product.get('handle')} must model a real feed"
        assert isinstance(product.get("images"), list)


def test_a_variant_without_featured_image_uses_the_image_matching_its_variant_id():
    """Step 3: featured_image is null on the live feed, so variant_ids decides."""
    result = _read_real_feed()
    rows = [row for row in result.offers if row["external_product_id"] == "7001"]
    assert len(rows) == 1
    assert rows[0]["image_url"] == "https://cdn.example.test/ogx-front.jpg"


def test_variant_featured_image_is_preferred_over_the_variant_ids_match():
    """Step 2 outranks step 3."""
    result = _read_real_feed()
    rows = {
        row["variant_key"]: row
        for row in result.offers
        if row["external_product_id"] == "7002"
    }
    # Variant 21 carries featured_image, so that wins over the images-list entry.
    assert rows["21"]["image_url"] == "https://cdn.example.test/cerave-featured.jpg"
    # Variant 22 has featured_image = null, so its variant_ids match is used.
    assert rows["22"]["image_url"] == "https://cdn.example.test/cerave-variant.jpg"


def test_a_product_with_no_image_anywhere_yields_none_and_never_raises():
    result = _read_real_feed()
    rows = [row for row in result.offers if row["external_product_id"] == "7003"]
    assert len(rows) == 1
    assert rows[0]["image_url"] is None


def test_oddly_shaped_image_fields_are_ignored_and_a_valid_entry_still_wins():
    """A string image, a string image entry and a missing src must not raise."""
    result = _read_real_feed()
    rows = [row for row in result.offers if row["external_product_id"] == "7004"]
    assert len(rows) == 1
    assert rows[0]["image_url"] == "https://cdn.example.test/odd-valid.jpg"


def test_the_product_row_gets_the_product_picture_too():
    """image_source_url is the own-catalogue field; it must follow the same rules."""
    result = _read_real_feed(is_own=True)
    products = {row["external_product_id"]: row for row in result.own_products}
    assert products["7001"]["image_source_url"] == "https://cdn.example.test/ogx-front.jpg"
    assert products["7003"]["image_source_url"] is None
    assert products["7004"]["image_source_url"] == "https://cdn.example.test/odd-valid.jpg"


def test_the_older_single_image_key_still_wins():
    """Step 1: a feed that does carry image keeps working, unchanged."""
    payload = {
        "products": [
            {
                "id": 8001,
                "handle": "legacy",
                "title": "Legacy Feed Product 100ml",
                "vendor": "Legacy",
                "image": {"src": "https://cdn.example.test/legacy.jpg"},
                "images": [
                    {"id": 1, "src": "https://cdn.example.test/other.jpg", "variant_ids": [51]}
                ],
                "variants": [
                    {
                        "id": 51,
                        "title": "100ml",
                        "sku": "LEG-100",
                        "price": "1000.00",
                        "compare_at_price": None,
                        "available": True,
                        "barcode": "",
                        "featured_image": {"src": "https://cdn.example.test/featured.jpg"},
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
    result = read_feed(
        client,
        _store(is_own=True, domain="shop.test", base_url="https://shop.test", feed_origin=None),
    )
    assert result.offers[0]["image_url"] == "https://cdn.example.test/legacy.jpg"
    assert result.own_products[0]["image_source_url"] == "https://cdn.example.test/legacy.jpg"