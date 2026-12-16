"""VitaWell: prices come from category-page cards only."""

from __future__ import annotations

from product_intel.extract.custom import registry, vitawell
from product_intel.models import StoreConfig
from product_intel.polite_http import PoliteHttp
from tests.product_intel_fake_http import FakeResponse, FakeSession

STORE = StoreConfig(id="s", domain="vitawell.lk", display_name="VitaWell", is_own=False,
                    platform="custom", extraction_route="custom_generic", base_url="https://vitawell.lk")


def _card(pid, title, prices):
    spans = "".join(f'<span class="price">LKR {p}</span>' for p in prices)
    return (f'<div class="each-pro"><img src="https://vitawell.lk/i/{pid}.png"/><div class="price-box">'
            f'<span class="regular-price" id="product-price-{pid}">{spans}</span></div>'
            f'<h3><a href="https://www.vitawell.lk/p/{pid}.html" title="{title}">{title}</a></h3></div>')


def _page(body_class, *cards):
    return f'<html><body class=" {body_class}">{"".join(cards)}<p>Spend LKR 50.00 or more</p></body></html>'


CATEGORY = _page("catalog-category-view", _card(11, "Fish Oil 1000mg", ["12,370.00"]),
                 _card(12, "Super Greens", ["8,000.00", "6,300.00"]))


def test_cards_are_read_with_their_own_price():
    offers, priced = vitawell.parse_listing(CATEGORY, "https://vitawell.lk/digestion.html", STORE)
    assert priced
    assert [(o["external_product_id"], o["title"], o["price_lkr"]) for o in offers] == [
        ("11", "Fish Oil 1000mg", 12370.0), ("12", "Super Greens", 6300.0),
    ]


def test_a_product_page_gives_nothing_even_though_it_shows_prices():
    html = _page("catalog-product-view", _card(99, "Recently viewed", ["12,590.00"]))
    assert vitawell.parse_listing(html, "https://vitawell.lk/x.html", STORE) == ([], False)


def test_a_full_read_keeps_each_product_once_and_skips_retired_pages():
    sitemap = "<?xml version='1.0'?><urlset>" + "".join(
        f"<url><loc>http://www.vitawell.lk/index.php/{p}</loc></url>"
        for p in ["a.html", "b.html", *[f"gone-{i}.html" for i in range(12)], "c.html"]
    ) + "</urlset>"

    def router(url):
        if url.endswith("sitemap.xml"):
            return FakeResponse(status_code=200, body=sitemap.encode(), headers={"content-type": "application/xml"})
        if "gone-" in url:
            return FakeResponse(status_code=404, body=b"")
        return FakeResponse(status_code=200, body=CATEGORY.encode(), headers={"content-type": "text/html"})

    now = [0.0]
    client = PoliteHttp(session=FakeSession(router), robots_enabled=False, min_interval_sec=0,
                        sleep=lambda s: now.__setitem__(0, now[0] + s), clock=lambda: now[0])
    result = vitawell.read(client, STORE)
    assert result.status == "complete"
    assert sorted(o["external_product_id"] for o in result.offers) == ["11", "12"]


def test_the_shop_is_read_by_its_own_module():
    assert registry.module_for("vitawell.lk") is vitawell
