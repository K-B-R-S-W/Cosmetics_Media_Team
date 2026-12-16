"""healthguard.lk: a Magento 2 pharmacy whose sitemap is at /sitemap/sitemap.xml.

Product and category pages share one flat URL shape, so the page's body class decides
what is a product. The catalogue is mostly medicines, so a brand-scoped scan (the brands
we sell, matched on the URL slug) is the normal way to read it.
"""

from __future__ import annotations

import re
from typing import Any, Callable, Iterable
from urllib.parse import urlsplit

from product_intel.extract.custom.base import (
    H1_RE,
    _offer,
    _read_product_urls,
    _slug_brand_matches,
    parse_locs,
    read_tracked_urls,
    strip_tags,
    to_float,
    visible_stock,
)
from product_intel.models import ExtractionResult, StoreConfig
from product_intel.normalise import infer_brand_raw
from product_intel.polite_http import PoliteHttp
from product_intel.sitemap import SitemapRules

SITEMAP_URL = "https://www.healthguard.lk/sitemap/sitemap.xml"
_RULES = SitemapRules("healthguard.lk", ())

_PRODUCT_RE = re.compile(r"<body[^>]*class=\"[^\"]*\bcatalog-product-view\b", re.I)
_TITLE_RES = (
    re.compile(r"data-ui-id=\"page-title-wrapper\"[^>]*>(.*?)</span>", re.I | re.S),
    H1_RE,
)
_FINAL_PRICE_RES = (
    re.compile(r"<meta[^>]+property=\"product:price:amount\"[^>]+content=\"([\d.]+)\"", re.I),
    re.compile(r"data-price-amount=\"([\d.]+)\"[^>]*data-price-type=\"finalPrice\"", re.I),
    re.compile(r"data-price-type=\"finalPrice\"[^>]*data-price-amount=\"([\d.]+)\"", re.I),
)
_TEXT_PRICE_RE = re.compile(r"(?:Rs\.?|LKR)\s*([\d,]+(?:\.\d+)?)", re.I)
_IMAGE_RE = re.compile(r"<meta[^>]+property=\"og:image\"[^>]+content=\"([^\"]+)\"", re.I)


def parse_product(html: str, url: str, store: StoreConfig) -> tuple[list[dict[str, Any]], bool]:
    if not _PRODUCT_RE.search(html or ""):
        return [], False
    heading = next((m for m in (p.search(html) for p in _TITLE_RES) if m), None)
    title = strip_tags(heading.group(1)) if heading else ""
    if not title:
        return [], False
    after = html[heading.start():]
    price = None
    # The first price after the product's own heading; related products come later.
    for pattern in _FINAL_PRICE_RES:
        found = pattern.search(after) or pattern.search(html)
        if found:
            price = to_float(found.group(1))
            break
    if price is None:
        found = _TEXT_PRICE_RE.search(strip_tags(after))
        price = to_float(found.group(1)) if found else None
    image = _IMAGE_RE.search(html)
    offer = _offer(
        store,
        url=url,
        title=title,
        brand_raw=infer_brand_raw(
            title, None, store_label=store.display_name, brand_source=store.brand_source
        ),
        sku=None,
        barcode=None,
        gtin=None,
        variant_text=None,
        price=price,
        currency="LKR",
        in_stock=visible_stock(strip_tags(after[:8000])),
        stock_source="page",
        image_url=image.group(1) if image else None,
        source_url=url,
    )
    return [offer], bool(price)


PARSER = parse_product


def product_candidates(urls: Iterable[str]) -> list[str]:
    """Single-segment paths: every product, plus a few category pages the parser skips."""
    out = []
    for raw in urls:
        parts = urlsplit(str(raw))
        segments = [s for s in parts.path.split("/") if s]
        if len(segments) == 1 and not parts.query:
            out.append(str(raw))
    return list(dict.fromkeys(out))


def read(
    client: PoliteHttp,
    store: StoreConfig,
    *,
    scope: str = "brand_scoped",
    brand_allowlist: Iterable[str] | None = None,
    stop_requested: Callable[[], bool] | None = None,
    page_limit: int | None = None,
) -> ExtractionResult:
    result = ExtractionResult(store_domain=store.domain, route=store.extraction_route, scope=scope)
    response = client.fetch(SITEMAP_URL, cap=40_000_000)
    if not response.ok:
        result.status = "blocked" if response.blocked else "failed"
        result.error_class = response.error_class or "sitemap"
        result.add_error(result.error_class, response.error or "sitemap not readable", url=SITEMAP_URL)
        return result
    urls = product_candidates(parse_locs(response.text)[0])
    if scope == "brand_scoped":
        allow = {str(value) for value in (brand_allowlist or set()) if value}
        urls = [url for url in urls if _slug_brand_matches(url, allow, _RULES)]
    if page_limit is not None:
        urls = urls[: max(0, int(page_limit))]
    read_result = _read_product_urls(
        client, store, urls, parse_product, scope=scope,
        stop_requested=stop_requested, min_price_rate=80.0,
    )
    read_result.notes = [f"pages selected from the sitemap: {len(urls)}", *read_result.notes]
    return read_result


def read_tracked(
    client: PoliteHttp,
    store: StoreConfig,
    urls,
    *,
    stop_requested: Callable[[], bool] | None = None,
    page_limit: int | None = None,
) -> ExtractionResult:
    return read_tracked_urls(
        client, store, urls, parse_product, stop_requested=stop_requested, page_limit=page_limit
    )
