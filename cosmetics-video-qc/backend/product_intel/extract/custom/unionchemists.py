"""unionchemistspharmacy.lk: a WooCommerce pharmacy that refuses direct requests.

Every request is usually a paid one, so only the product sitemaps are read (not the
sitemap index and its page, tag and category files), and a brand-scoped scan reads only
the product pages whose slug names a brand we sell.
"""

from __future__ import annotations

from typing import Callable, Iterable

from product_intel.extract.custom import generic
from product_intel.extract.custom.base import (
    _read_product_urls,
    _slug_brand_matches,
    parse_locs,
    read_tracked_urls,
)
from product_intel.models import ExtractionResult, StoreConfig
from product_intel.polite_http import PoliteHttp
from product_intel.sitemap import SitemapRules

BASE = "https://unionchemistspharmacy.lk"
SITEMAP_URLS = tuple(f"{BASE}/product-sitemap{n}.xml" for n in ("", "2", "3"))
_RULES = SitemapRules("unionchemistspharmacy.lk", ())


def PARSER(html: str, url: str, store: StoreConfig):
    return generic.parse_auto(html, url, store)


def read(
    client: PoliteHttp,
    store: StoreConfig,
    *,
    scope: str = "brand_scoped",
    brand_allowlist: Iterable[str] | None = None,
    stop_requested: Callable[[], bool] | None = None,
    page_limit: int | None = None,
) -> ExtractionResult:
    urls: list[str] = []
    failures = []
    for sitemap_url in SITEMAP_URLS:
        response = client.fetch(sitemap_url, cap=40_000_000)
        if response.ok:
            urls += [u for u in parse_locs(response.text)[0] if "/product/" in u]
        else:
            failures.append((sitemap_url, response))
    if not urls:
        result = ExtractionResult(store_domain=store.domain, route=store.extraction_route, scope=scope)
        last = failures[-1][1] if failures else None
        result.status = "blocked" if last is not None and last.blocked else "failed"
        result.error_class = (last.error_class if last is not None else None) or "sitemap"
        for sitemap_url, response in failures:
            result.add_error(response.error_class or "sitemap", response.error or "sitemap not readable", url=sitemap_url)
        return result
    urls = list(dict.fromkeys(urls))
    if scope == "brand_scoped":
        allow = {str(value) for value in (brand_allowlist or set()) if value}
        urls = [url for url in urls if _slug_brand_matches(url, allow, _RULES)]
    if page_limit is not None:
        urls = urls[: max(0, int(page_limit))]
    read_result = _read_product_urls(
        client, store, urls, PARSER, scope=scope, stop_requested=stop_requested, min_price_rate=80.0
    )
    read_result.notes = [f"pages selected from the product sitemaps: {len(urls)}", *read_result.notes]
    for sitemap_url, response in failures:
        read_result.add_error(response.error_class or "sitemap", response.error or "sitemap not readable", url=sitemap_url)
    if failures and read_result.status == "complete":
        read_result.status = "partial"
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
        client, store, urls, PARSER, stop_requested=stop_requested, page_limit=page_limit
    )
