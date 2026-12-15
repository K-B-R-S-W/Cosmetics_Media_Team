"""The generic custom-site reader and the sitemap rules a store row can carry."""

from __future__ import annotations

from pathlib import Path

from product_intel.extract.custom import beautyharbour, generic, hibeauty, watsans
from product_intel.extract.custom.registry import module_for
from product_intel.models import StoreConfig
from product_intel.polite_http import PoliteHttp
from product_intel.sitemap import STORE_RULES, rules_for_store
from tests.product_intel_fake_http import FakeResponse, FakeSession

FIXTURES = Path(__file__).with_name("fixtures") / "product_intel"
WATSANS = (FIXTURES / "watsans_page.html").read_text(encoding="utf-8")
HIBEAUTY = (FIXTURES / "hibeauty_page.html").read_text(encoding="utf-8")


def _store(domain="newshop.lk", **overrides) -> StoreConfig:
    values = {
        "id": f"store-{domain}", "domain": domain, "display_name": "New Shop", "is_own": False,
        "platform": "custom", "extraction_route": "custom_generic",
        "base_url": f"https://{domain}", "brand_source": "title_derived", "stock_source": "page",
    }
    values.update(overrides)
    return StoreConfig(**values)


def _client(router) -> PoliteHttp:
    return PoliteHttp(session=FakeSession(router), robots_enabled=False, min_interval_sec=0)


def test_registered_stores_keep_their_own_modules_and_rules():
    assert module_for("watsans.lk") is watsans
    assert module_for("Hibeauty.LK") is hibeauty
    assert module_for("beautyharbour.lk") is beautyharbour
    assert module_for("anything-else.lk") is generic
    assert rules_for_store(_store("watsans.lk", custom_product_prefix="zzz")) is STORE_RULES["watsans.lk"]


def test_a_store_row_prefix_becomes_sitemap_rules():
    rules = rules_for_store(_store(custom_product_prefix=" /Product/ , shop-item;"))
    assert rules.domain == "newshop.lk"
    assert rules.product_prefixes == ("product", "shop-item")
    assert rules_for_store(_store(custom_product_prefix=None)) is None
    assert rules_for_store(_store(custom_product_prefix="  ,  ")) is None


def test_store_config_reads_the_new_columns_and_defaults():
    row = {"id": "1", "domain": "a.lk", "platform": "custom", "extraction_route": "custom_generic", "base_url": "https://a.lk"}
    plain = StoreConfig.from_row(row)
    assert plain.custom_product_prefix is None and plain.counts_in_analysis is True
    full = StoreConfig.from_row({**row, "custom_product_prefix": "product", "counts_in_analysis": False})
    assert full.custom_product_prefix == "product" and full.counts_in_analysis is False


def test_parse_auto_uses_jsonld_then_the_visible_price():
    store = _store()
    offers, priced = generic.parse_auto(WATSANS, "https://newshop.lk/product/a", store)
    assert priced is True and offers[0]["price_lkr"] == 4800.0
    offers, priced = generic.parse_auto(HIBEAUTY, "https://newshop.lk/product/b", store)
    assert priced is True and offers and offers[0]["stock_source"] == "page"
    offers, priced = generic.parse_auto("<html><body>nothing here</body></html>", "https://newshop.lk/product/c", store)
    assert offers == [] and priced is False


def test_generic_read_scans_only_the_prefixed_pages_of_a_new_store():
    def router(url):
        if url.endswith("/sitemap.xml"):
            return FakeResponse(
                status_code=200,
                body=(
                    b'<?xml version="1.0"?><urlset>'
                    b"<url><loc>https://newshop.lk/product/loreal-shampoo</loc></url>"
                    b"<url><loc>https://newshop.lk/product/other</loc></url>"
                    b"<url><loc>https://newshop.lk/blog/post</loc></url>"
                    b"<url><loc>https://newshop.lk/category/hair</loc></url>"
                    b"</urlset>"
                ),
                headers={"content-type": "application/xml"},
            )
        if "/product/" in url:
            return FakeResponse(status_code=200, body=WATSANS.encode("utf-8"), headers={"content-type": "text/html"})
        return FakeResponse(status_code=404, body=b"")

    result = generic.read(_client(router), _store(custom_product_prefix="product"), scope="full_catalogue")
    assert result.errors == [] or all(e.get("class") != "setup" for e in result.errors)
    assert len(result.offers) == 2  # only the two /product/ pages were read
    assert all(row["price_lkr"] == 4800.0 for row in result.offers)


def test_generic_read_without_a_prefix_fails_with_a_clear_setup_message():
    result = generic.read(_client(lambda url: FakeResponse(status_code=404, body=b"")), _store())
    assert result.status == "failed"
    assert any("product URL prefix" in str(e.get("message")) for e in result.errors)
