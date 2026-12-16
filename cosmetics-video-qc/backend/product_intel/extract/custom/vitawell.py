"""vitawell.lk: an old Magento site that prints prices only on its category pages.

A product page carries no price of its own, so the catalogue is read from the product
cards on the category pages (the page's body class says which pages those are). The same
product is listed under several categories and is kept once, by its Magento product id.
"""

from __future__ import annotations

import html as html_lib
import re
from typing import Any, Callable, Iterable
from urllib.parse import urlsplit

from product_intel.extract.custom.base import _offer, collect_sitemap_urls, strip_tags, to_float
from product_intel.models import ExtractionResult, StoreConfig
from product_intel.normalise import infer_brand_raw
from product_intel.polite_http import PoliteHttp

MAX_PAGE_BYTES = 6_000_000
MAX_CONSECUTIVE_FAILURES = 8
# The site's firewall refused us after about 27 pages at one per second.
SECONDS_PER_PAGE = 4.0

_CATEGORY_RE = re.compile(r"<body[^>]*class=\"[^\"]*\bcatalog-category-view\b", re.I)
_ID_RE = re.compile(r"id=\"product-price-(\d+)\"")
_PRICE_RE = re.compile(r"LKR\s*([\d,]+(?:\.\d+)?)", re.I)
_LINK_RE = re.compile(r"<h3>\s*<a href=\"([^\"]+)\"[^>]*>(.*?)</a>", re.I | re.S)
_IMAGE_RE = re.compile(r"<img[^>]+src=\"([^\"]+)\"", re.I)


def parse_listing(html: str, url: str, store: StoreConfig) -> tuple[list[dict[str, Any]], bool]:
    """The product cards of one category page. Any other page gives nothing."""
    if not _CATEGORY_RE.search(html or ""):
        return [], False
    offers = []
    for card in html.split('class="each-pro"')[1:]:
        link = _LINK_RE.search(card)
        if not link:
            continue
        card = card[: link.end()]
        product_id = _ID_RE.search(card)
        # A sale card prints the old and the new price; the customer pays the lower one.
        prices = [p for p in (to_float(v) for v in _PRICE_RE.findall(card)) if p and p > 0]
        title = strip_tags(html_lib.unescape(link.group(2)))
        if not product_id or not prices or not title:
            continue
        image = _IMAGE_RE.search(card)
        source_url = html_lib.unescape(link.group(1))
        offers.append(
            _offer(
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
                price=min(prices),
                currency="LKR",
                in_stock=None,
                stock_source="page",
                image_url=image.group(1) if image else None,
                source_url=source_url,
                external_product_id=product_id.group(1),
            )
        )
    return offers, bool(offers)


PARSER = parse_listing


def _candidate_pages(urls: Iterable[str]) -> list[str]:
    pages = []
    for raw in urls:
        parts = urlsplit(str(raw))
        path = parts.path
        if parts.query or not path.endswith(".html") or "catalog/product/view" in path:
            continue
        pages.append(parts._replace(scheme="https").geturl())
    return list(dict.fromkeys(pages))


def read(
    client: PoliteHttp,
    store: StoreConfig,
    *,
    scope: str = "full_catalogue",
    brand_allowlist: Iterable[str] | None = None,
    stop_requested: Callable[[], bool] | None = None,
    page_limit: int | None = None,
) -> ExtractionResult:
    result = ExtractionResult(store_domain=store.domain, route=store.extraction_route, scope=scope)
    result.status = ""
    for host in ("vitawell.lk", "www.vitawell.lk"):
        client.set_host_interval_override(host, SECONDS_PER_PAGE)
    urls, stats, errors, blocked = collect_sitemap_urls(client, store.base_url)
    result.errors.extend(errors)
    pages = _candidate_pages(urls)
    if page_limit is not None:
        pages = pages[: max(0, int(page_limit))]
    result.notes.append(f"sitemap URLs: {stats['sitemap_urls_total']}; pages to check: {len(pages)}")
    if blocked or not pages:
        result.status = "blocked" if blocked else "failed"
        result.error_class = "blocked" if blocked else "sitemap"
        return result

    found: dict[str, dict[str, Any]] = {}
    failures = 0
    incomplete = False
    for url in pages:
        if stop_requested and stop_requested():
            incomplete = True
            result.add_error("stopped", "scan stop requested")
            break
        result.pages_attempted += 1
        response = client.fetch(url, cap=MAX_PAGE_BYTES)
        if response.blocked:
            result.status = "blocked"
            result.http_status = response.status
            result.error_class = response.error_class
            result.add_error(response.error_class or "blocked", response.error or "blocked", url=url)
            break
        if response.status in (404, 410):
            continue  # the sitemap still lists retired products
        if not response.ok:
            failures += 1
            incomplete = True
            result.add_error(response.error_class or "fetch", response.error or "fetch failed", url=url)
            if failures >= MAX_CONSECUTIVE_FAILURES:
                break
            continue
        failures = 0
        result.pages_read += 1
        offers, priced = parse_listing(response.text, url, store)
        if priced:
            result.price_pages += 1
        for offer in offers:
            found.setdefault(offer["external_product_id"], offer)

    result.offers = list(found.values())
    result.records_read = len(result.offers)
    result.expected_records = len(result.offers)
    result.price_parse_rate = 100.0 if result.offers else 0.0
    if result.status != "blocked":
        if not result.offers:
            result.status = "failed"
            result.error_class = "no_products"
            result.add_error("no_products", "no product cards found on any category page")
        else:
            result.status = "partial" if incomplete or page_limit is not None else "complete"
    return result


def read_tracked(
    client: PoliteHttp,
    store: StoreConfig,
    urls,
    *,
    stop_requested: Callable[[], bool] | None = None,
    page_limit: int | None = None,
) -> ExtractionResult:
    """Prices live on the category pages, so a tracked run reads those and keeps the tracked products."""
    result = read(client, store, scope="tracked", stop_requested=stop_requested, page_limit=page_limit)
    wanted = {str(url) for url in urls if url}
    result.offers = [o for o in result.offers if o["source_url"] in wanted]
    result.records_read = len(result.offers)
    result.expected_records = len(wanted)
    return result
