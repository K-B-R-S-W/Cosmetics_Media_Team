"""Platform detection: Shopify, WooCommerce, custom (prefix guess) and the needs-setup cases."""

from __future__ import annotations

import json

from product_intel.detect import (
    ROUTE_CUSTOM,
    ROUTE_SHOPIFY,
    ROUTE_WOO,
    STATUS_NEEDS_SETUP,
    STATUS_OK,
    detect_store,
    guess_product_prefix,
)
from product_intel.polite_http import PoliteHttp
from tests.product_intel_fake_http import FakeResponse, FakeSession


def _client(router) -> PoliteHttp:
    return PoliteHttp(session=FakeSession(router), robots_enabled=False, min_interval_sec=0, sleep=lambda _s: None)


def _json(payload, status=200):
    return FakeResponse(status_code=status, body=json.dumps(payload).encode(), headers={"content-type": "application/json"})


def _xml(urls):
    body = "<?xml version='1.0'?><urlset>" + "".join(f"<url><loc>{u}</loc></url>" for u in urls) + "</urlset>"
    return FakeResponse(status_code=200, body=body.encode(), headers={"content-type": "application/xml"})


def test_shopify_with_a_real_vendor_uses_it_and_reads_barcodes():
    def router(url):
        if "/products.json" in url:
            return _json({"products": [{"vendor": "Optimum Nutrition", "variants": [{"barcode": "748927"}]}]})
        return FakeResponse(status_code=404, body=b"")

    result = detect_store(_client(router), "vitawell.lk")
    assert result.status == STATUS_OK and result.platform == "shopify"
    assert result.extraction_route == ROUTE_SHOPIFY
    assert result.brand_source == "vendor" and result.barcode_source == "feed"
    assert result.feed_origin == "https://vitawell.lk"


def test_shopify_whose_vendor_is_the_store_name_derives_the_brand_from_titles():
    def router(url):
        if "/products.json" in url:
            return _json({"products": [{"vendor": "VitaWell", "variants": [{"barcode": ""}]}]})
        return FakeResponse(status_code=404, body=b"")

    result = detect_store(_client(router), "vitawell.lk")
    assert result.brand_source == "title_derived" and result.barcode_source == "none"


def test_woocommerce_store_api():
    def router(url):
        if "wp-json/wc/store/v1/products" in url:
            return _json([{"id": 1, "brands": [{"name": "Swisse"}]}])
        return FakeResponse(status_code=404, body=b"")

    result = detect_store(_client(router), "shopglobal.lk")
    assert result.status == STATUS_OK and result.platform == "woocommerce"
    assert result.extraction_route == ROUTE_WOO and result.brand_source == "brand_taxonomy"


def test_custom_site_gets_its_product_prefix_from_the_sitemap():
    urls = [f"https://healthy.lk/product-details/item-{i}" for i in range(6)] + [
        "https://healthy.lk/blog/news", "https://healthy.lk/about/us",
    ]

    def router(url):
        if url.endswith("/sitemap.xml"):
            return _xml(urls)
        return FakeResponse(status_code=404, body=b"")

    result = detect_store(_client(router), "healthy.lk")
    assert result.status == STATUS_OK and result.platform == "custom"
    assert result.extraction_route == ROUTE_CUSTOM
    assert result.custom_product_prefix == "product-details"


def test_a_site_with_no_readable_structure_needs_setup_with_a_reason():
    result = detect_store(_client(lambda url: FakeResponse(status_code=404, body=b"")), "mystery.lk")
    assert result.status == STATUS_NEEDS_SETUP
    assert "Needs setup" in result.notes and "no readable sitemap" in result.notes


def test_a_blocked_site_needs_setup_and_never_raises():
    def router(url):
        return FakeResponse(status_code=429, body=b"", headers={"retry-after": "1"})

    result = detect_store(_client(router), "blocked.lk")
    assert result.status == STATUS_NEEDS_SETUP


def test_no_domain_needs_setup():
    assert detect_store(_client(lambda url: None), "").status == STATUS_NEEDS_SETUP


def test_prefix_guess_needs_enough_urls_and_a_clear_majority():
    many = [f"https://a.lk/p/{i}" for i in range(5)]
    assert guess_product_prefix(many, "a.lk")[0] == "p"
    assert guess_product_prefix(many[:2], "a.lk")[0] is None  # too few
    mixed = [f"https://a.lk/p/{i}" for i in range(3)] + [f"https://a.lk/q/{i}" for i in range(3)] + [f"https://a.lk/r/{i}" for i in range(3)]
    assert guess_product_prefix(mixed, "a.lk")[0] is None  # no majority
    langs = [f"https://a.lk/en/item/{i}" for i in range(4)]
    assert guess_product_prefix(langs, "a.lk")[0] == "item"
    assert guess_product_prefix([f"https://other.lk/p/{i}" for i in range(5)], "a.lk")[0] is None


def test_products_published_under_shop_are_found_despite_an_image_sitemap():
    urls = [f"https://factory.lk/shop/whey-{i}/" for i in range(20)] + [
        f"https://factory.lk/wp-content/uploads/2026/whey-{i}.png" for i in range(60)
    ]
    assert guess_product_prefix(urls, "factory.lk")[0] == "shop"


def test_shop_does_not_beat_a_real_product_prefix():
    urls = [f"https://a.lk/shop/list-{i}" for i in range(30)] + [f"https://a.lk/product/p-{i}" for i in range(5)]
    assert guess_product_prefix(urls, "a.lk")[0] == "product"


def test_a_front_controller_is_not_a_product_prefix():
    urls = [f"https://old.lk/index.php/page-{i}.html" for i in range(40)]
    assert guess_product_prefix(urls, "old.lk")[0] is None


def test_upload_folders_alone_are_not_a_product_prefix():
    urls = [f"https://a.lk/wp-content/uploads/file-{i}" for i in range(40)]
    assert guess_product_prefix(urls, "a.lk")[0] is None


def test_woocommerce_category_and_tag_pages_do_not_outvote_products_under_shop():
    urls = [f"https://factory.lk/shop/whey-{i}/" for i in range(20)] + [
        f"https://factory.lk/product-category/cat-{i}/" for i in range(17)
    ] + [f"https://factory.lk/product-tag/tag-{i}/" for i in range(9)]
    assert guess_product_prefix(urls, "factory.lk")[0] == "shop"
