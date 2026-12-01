from __future__ import annotations

from pathlib import Path

from product_intel.extract.custom import watsans
from product_intel.extract.custom.base import (
    collect_sitemap_urls,
    parse_jsonld_page,
    parse_visible_page,
)
from product_intel.models import StoreConfig
from product_intel.polite_http import PoliteHttp
from product_intel.sitemap import STORE_RULES, filter_sitemap_urls
from tests.product_intel_fake_http import FakeResponse, FakeSession

FIXTURES = Path(__file__).with_name("fixtures") / "product_intel"


def _store(domain: str, **overrides) -> StoreConfig:
    names = {
        "beautyharbour.lk": "Beauty Harbour",
        "hibeauty.lk": "Hi Beauty",
        "watsans.lk": "Watsons",
    }
    values = {
        "id": f"store-{domain}",
        "domain": domain,
        "display_name": names.get(domain, domain),
        "is_own": False,
        "platform": "custom",
        "extraction_route": "custom_jsonld",
        "base_url": f"https://{domain}",
        "brand_source": "jsonld_brand",
        "stock_source": "jsonld",
    }
    values.update(overrides)
    return StoreConfig(**values)


def test_sitemap_filter_keeps_only_product_detail_urls():
    bh = STORE_RULES["beautyharbour.lk"]
    kept, removed, total = filter_sitemap_urls(
        [
            "https://www.beautyharbour.lk/product/cerave-cleanser",
            "https://beautyharbour.lk/en/product/another",
            "https://beautyharbour.lk/shop",
            "https://beautyharbour.lk/blog/post",
            "https://beautyharbour.lk/",
            "https://beautyharbour.lk/product/cerave-cleanser",
            "https://beautyharbour.lk/uploads/a.jpg",
        ],
        bh,
    )
    assert len(kept) == 2
    assert removed["non_product_path:shop"] == 1
    assert removed["non_product_path:blog"] == 1
    assert removed["non_product_path:root"] == 1
    assert removed["duplicate"] == 1
    assert removed["asset"] == 1
    assert total == 7

    hi, removed_hi, _ = filter_sitemap_urls(
        [
            "https://hibeauty.lk/products/Medicube-Serum/100",
            "https://hibeauty.lk/categories/skincare",
            "https://hibeauty.lk/collections/new",
        ],
        STORE_RULES["hibeauty.lk"],
    )
    assert len(hi) == 1
    assert removed_hi["non_product_path:categories"] == 1
    assert removed_hi["non_product_path:collections"] == 1

    wa, removed_wa, _ = filter_sitemap_urls(
        [
            "https://watsans.lk/product-details/loreal-shampoo",
            "https://watsans.lk/brand/loreal",
            "https://watsans.lk/product-list/shampoo",
            "https://watsans.lk/blog-details/post",
        ],
        STORE_RULES["watsans.lk"],
    )
    assert len(wa) == 1
    assert removed_wa["non_product_path:brand"] == 1
    assert removed_wa["non_product_path:product-list"] == 1
    assert removed_wa["non_product_path:blog-details"] == 1


def test_collect_sitemap_urls_follows_an_index_and_counts_urlset_locs():
    def router(url):
        if url.endswith("/sitemap.xml"):
            return FakeResponse(
                status_code=200,
                body=(
                    b'<?xml version="1.0"?><sitemapindex>'
                    b"<sitemap><loc>https://shop.test/child.xml</loc></sitemap>"
                    b"</sitemapindex>"
                ),
                headers={"content-type": "application/xml"},
            )
        if url.endswith("/child.xml"):
            return FakeResponse(
                status_code=200,
                body=(
                    b'<?xml version="1.0"?><urlset>'
                    b"<url><loc>https://shop.test/product/a</loc></url>"
                    b"<url><loc>https://shop.test/category/b</loc></url>"
                    b"<url><loc>https://shop.test/blog/c</loc></url>"
                    b"</urlset>"
                ),
                headers={"content-type": "application/xml"},
            )
        return FakeResponse(status_code=404, body=b"")

    client = PoliteHttp(session=FakeSession(router), robots_enabled=False, min_interval_sec=0)
    urls, stats, errors, blocked = collect_sitemap_urls(client, "https://shop.test")
    assert blocked is False
    assert errors == []
    assert stats["sitemap_fetches"] == 2
    assert stats["sitemap_urls_total"] == 3
    assert len(urls) == 3


def test_watsans_jsonld_page_parser_uses_price_stock_brand_and_size():
    html = (FIXTURES / "watsans_page.html").read_text(encoding="utf-8")
    store = _store("watsans.lk")
    offers, priced = parse_jsonld_page(
        html,
        "https://watsans.lk/product-details/loreal-elvive-hydra-pure-72h-purifying-shampoo-400ml",
        store,
    )
    assert priced is True
    assert len(offers) == 1
    row = offers[0]
    assert row["title"].startswith("Loreal Elvive")
    assert row["brand_raw"] == "Loreal"
    assert row["price_lkr"] == 4800.0
    assert row["stock_state"] == "in_stock"
    assert row["stock_source"] == "jsonld"
    assert row["size_value"] == 400.0
    assert row["size_unit"] == "ml"
    assert row["gtin"] is None


def test_beautyharbour_jsonld_without_availability_falls_back_to_the_badge():
    html = (FIXTURES / "beautyharbour_page.html").read_text(encoding="utf-8")
    store = _store("beautyharbour.lk")
    offers, priced = parse_jsonld_page(
        html,
        "https://beautyharbour.lk/product/cerave-sa-smoothing-cleanser-473ml",
        store,
    )
    assert priced is True
    row = offers[0]
    assert row["price_lkr"] == 15950.0
    assert row["stock_state"] == "out_of_stock"
    assert row["stock_source"] == "page"
    assert row["size_value"] == 473.0
    assert row["brand_raw"].lower() == "cerave"


def test_hibeauty_visible_page_parser_reads_price_stock_brand_and_code():
    html = (FIXTURES / "hibeauty_page.html").read_text(encoding="utf-8")
    store = _store(
        "hibeauty.lk",
        extraction_route="custom_visible_price",
        brand_source="title_derived",
        stock_source="page",
    )
    offers, priced = parse_visible_page(
        html,
        "https://hibeauty.lk/products/Medicube-PDRN-Pink-Peptide-Serum/100",
        store,
    )
    assert priced is True
    row = offers[0]
    assert row["price_lkr"] == 8285.0
    assert row["stock_state"] == "in_stock"
    assert row["brand_raw"].lower() == "medicube"
    assert row["sku"] == "P0095"
    assert row["currency"] == "LKR"


def _custom_router(*, sitemap_urls: list[str], pages: dict[str, str]):
    def router(url):
        if url.endswith("/sitemap.xml"):
            locs = "".join(f"<url><loc>{item}</loc></url>" for item in sitemap_urls)
            return FakeResponse(
                status_code=200,
                body=f'<?xml version="1.0"?><urlset>{locs}</urlset>'.encode("utf-8"),
                headers={"content-type": "application/xml"},
            )
        for path, html in pages.items():
            if url.endswith(path):
                return FakeResponse(status_code=200, body=html.encode("utf-8"))
        return FakeResponse(status_code=404, body=b"")

    return router


def test_custom_reader_is_complete_when_every_product_url_returns_a_price():
    page = (FIXTURES / "watsans_page.html").read_text(encoding="utf-8")
    url = "https://watsans.lk/product-details/loreal-elvive"
    client = PoliteHttp(
        session=FakeSession(_custom_router(sitemap_urls=[url], pages={"/loreal-elvive": page})),
        robots_enabled=False,
        min_interval_sec=0,
    )
    result = watsans.read(client, _store("watsans.lk"), scope="full_catalogue")
    assert result.status == "complete"
    assert result.pages_attempted == 1
    assert result.pages_read == 1
    assert result.price_parse_rate == 100.0
    assert len(result.offers) == 1


def test_custom_reader_is_partial_below_the_95_percent_price_rate():
    priced = (FIXTURES / "watsans_page.html").read_text(encoding="utf-8")
    unpriced = "<html><body><h1>No price here</h1></body></html>"
    first = "https://watsans.lk/product-details/loreal-a"
    second = "https://watsans.lk/product-details/loreal-b"
    client = PoliteHttp(
        session=FakeSession(
            _custom_router(
                sitemap_urls=[first, second],
                pages={"/loreal-a": priced, "/loreal-b": unpriced},
            )
        ),
        robots_enabled=False,
        min_interval_sec=0,
    )
    result = watsans.read(client, _store("watsans.lk"), scope="full_catalogue")
    assert result.status == "partial"
    assert result.price_parse_rate == 50.0


def test_a_timed_out_url_is_retried_once_and_can_reach_complete():
    page = (FIXTURES / "watsans_page.html").read_text(encoding="utf-8")
    url = "https://watsans.lk/product-details/loreal-elvive"
    attempts = {"count": 0}

    def router(target):
        if target.endswith("/sitemap.xml"):
            locs = f"<url><loc>{url}</loc></url>"
            return FakeResponse(
                status_code=200,
                body=f'<?xml version="1.0"?><urlset>{locs}</urlset>'.encode("utf-8"),
            )
        attempts["count"] += 1
        if attempts["count"] == 1:
            return FakeResponse(status_code=504, body=b"gateway timeout")
        return FakeResponse(status_code=200, body=page.encode("utf-8"))

    client = PoliteHttp(session=FakeSession(router), robots_enabled=False, min_interval_sec=0)
    result = watsans.read(client, _store("watsans.lk"), scope="full_catalogue")
    assert result.retried_pages == 1
    assert result.pages_read == 1
    assert result.status == "complete"
    assert len(result.offers) == 1


def test_a_200_page_without_a_product_is_recorded_as_read():
    empty = "<html><body><h1>Retired</h1><p>No longer available</p></body></html>"
    url = "https://watsans.lk/product-details/retired-page"
    client = PoliteHttp(
        session=FakeSession(
            _custom_router(sitemap_urls=[url], pages={"/retired-page": empty})
        ),
        robots_enabled=False,
        min_interval_sec=0,
    )
    result = watsans.read(client, _store("watsans.lk"), scope="full_catalogue")
    assert result.offers == []
    assert result.read_urls == [url]
    assert result.pages_read == 1


def test_a_blocked_url_is_never_retried():
    def router(target):
        if target.endswith("/sitemap.xml"):
            locs = "<url><loc>https://watsans.lk/product-details/x</loc></url>"
            return FakeResponse(
                status_code=200,
                body=f'<?xml version="1.0"?><urlset>{locs}</urlset>'.encode("utf-8"),
            )
        return FakeResponse(status_code=403, body=b"forbidden")

    client = PoliteHttp(session=FakeSession(router), robots_enabled=False, min_interval_sec=0)
    result = watsans.read(client, _store("watsans.lk"), scope="full_catalogue")
    assert result.status == "blocked"
    assert result.retried_pages == 0
    assert len(client.session.calls) == 2


def test_watsans_brand_scope_requires_an_allowlist_and_filters_by_slug():
    page = (FIXTURES / "watsans_page.html").read_text(encoding="utf-8")
    loreal = "https://watsans.lk/product-details/loreal-elvive"
    nivea = "https://watsans.lk/product-details/nivea-cream"
    client = PoliteHttp(
        session=FakeSession(
            _custom_router(sitemap_urls=[loreal, nivea], pages={"/loreal-elvive": page})
        ),
        robots_enabled=False,
        min_interval_sec=0,
    )

    no_allow = watsans.read(client, _store("watsans.lk", default_scope="brand_scoped"), scope="brand_scoped")
    assert no_allow.status == "partial"
    assert no_allow.error_class == "brand_scope"

    client = PoliteHttp(
        session=FakeSession(
            _custom_router(sitemap_urls=[loreal, nivea], pages={"/loreal-elvive": page})
        ),
        robots_enabled=False,
        min_interval_sec=0,
    )
    scoped = watsans.read(
        client,
        _store("watsans.lk", default_scope="brand_scoped"),
        scope="brand_scoped",
        brand_allowlist={"loreal"},
    )
    assert scoped.status == "complete"
    assert scoped.pages_attempted == 1
    assert len(scoped.offers) == 1
