"""beautyharbour.lk: page-by-page JSON-LD with a visible-price fallback."""

from __future__ import annotations

from typing import Callable, Iterable

from product_intel.extract.custom.base import parse_jsonld_page, read_custom_pages, read_tracked_urls
from product_intel.models import ExtractionResult, StoreConfig
from product_intel.polite_http import PoliteHttp
from product_intel.sitemap import rules_for, rules_for_store

PARSER = parse_jsonld_page


def read(
    client: PoliteHttp,
    store: StoreConfig,
    *,
    scope: str = "full_catalogue",
    brand_allowlist: Iterable[str] | None = None,
    stop_requested: Callable[[], bool] | None = None,
    page_limit: int | None = None,
) -> ExtractionResult:
    rules = rules_for_store(store) or rules_for("beautyharbour.lk")
    return read_custom_pages(
        client,
        store,
        rules,
        parse_jsonld_page,
        scope=scope,
        brand_allowlist=brand_allowlist,
        stop_requested=stop_requested,
        page_limit=page_limit,
    )


def read_tracked(
    client: PoliteHttp,
    store: StoreConfig,
    urls,
    *,
    stop_requested: Callable[[], bool] | None = None,
    page_limit: int | None = None,
) -> ExtractionResult:
    return read_tracked_urls(
        client,
        store,
        urls,
        parse_jsonld_page,
        stop_requested=stop_requested,
        page_limit=page_limit,
    )
