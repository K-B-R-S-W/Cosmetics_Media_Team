"""Healthguard reader, and what does and does not count as a CAPTCHA."""

from __future__ import annotations

import pytest

from product_intel.extract.custom import healthguard, registry
from product_intel.models import StoreConfig
from product_intel.polite_http import is_challenge_page
from product_intel.store_sync import _needs_setup

STORE = StoreConfig(id="s", domain="healthguard.lk", display_name="Healthguard", is_own=False,
                    platform="custom", extraction_route="custom_generic", base_url="https://healthguard.lk")
FILLER = "<p>vitamins and supplements</p>" * 3000


def _page(body_class, price_html):
    return (f'<html><body class="{body_class}"><h1>LAC Vitamin C 500mg 90s</h1>{price_html}'
            f'<span data-price-amount="999" data-price-type="finalPrice">related</span></body></html>')


def test_a_product_page_gives_its_own_price():
    html = _page("catalog-product-view", '<span data-price-amount="7900" data-price-type="finalPrice"></span>')
    offers, priced = healthguard.parse_product(html, "https://www.healthguard.lk/lac-vitamin-c", STORE)
    assert priced
    assert [(o["title"], o["price_lkr"]) for o in offers] == [("LAC Vitamin C 500mg 90s", 7900.0)]


def test_the_live_markup_has_no_h1_and_states_its_price_in_a_meta_tag():
    html = ('''<html><head><meta property="product:price:amount" content="7900"/></head>
    <body data-mage-init='{"loader": {}}' class="catalog-product-view product-lac">
    <h3 class="page-title" > <span class="base" data-ui-id="page-title-wrapper" itemprop="name">LAC VITAMIN C 500MG CAP 90S</span> </h3>
    <span data-price-amount="999" data-price-type="finalPrice"></span></body></html>''')
    offers, priced = healthguard.parse_product(html, "https://www.healthguard.lk/lac", STORE)
    assert priced
    assert [(o["title"], o["price_lkr"]) for o in offers] == [("LAC VITAMIN C 500MG CAP 90S", 7900.0)]


def test_a_category_page_gives_nothing():
    assert healthguard.parse_product(_page("catalog-category-view", ""), "https://x/health", STORE) == ([], False)


def test_only_flat_urls_are_read():
    urls = ["https://www.healthguard.lk/", "https://www.healthguard.lk/all-products/health",
            "https://www.healthguard.lk/lac-vitamin-c", "https://www.healthguard.lk/x?p=2"]
    assert healthguard.product_candidates(urls) == ["https://www.healthguard.lk/lac-vitamin-c"]


def test_the_shop_has_its_own_reader_and_needs_no_prefix():
    assert registry.module_for("healthguard.lk") is healthguard
    assert not _needs_setup({"domain": "healthguard.lk", "extraction_route": "custom_generic"})
    assert _needs_setup({"domain": "unknown.lk", "extraction_route": "custom_generic"})


@pytest.mark.parametrize("html,status,expected", [
    ("<title>Best Online Pharmacy</title><script src='recaptcha.js'></script>" + FILLER, 200, False),
    ("<title>The Curse Pre Workout</title><style>.e-form-recaptcha{}</style>" + FILLER, 200, False),
    ("<title>404 Not Found</title><div class='captcha'></div>" + FILLER, 404, False),
    ("<title>Just a moment...</title>" + FILLER, 200, True),
    ("<html>Please complete the CAPTCHA to continue</html>", 200, True),
    ("<title>Unavailable</title>verify you are human" + FILLER, 503, True),
    ("<title>Shop</title>" + FILLER, 200, False),
], ids=["recaptcha-widget", "css-class", "large-404", "cloudflare-title", "tiny-page", "503", "no-marker"])
def test_challenge_detection(html, status, expected):
    assert is_challenge_page(html, status) is expected
