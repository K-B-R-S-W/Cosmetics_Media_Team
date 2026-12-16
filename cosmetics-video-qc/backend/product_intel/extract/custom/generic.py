"""Generic custom-site reader: any store whose product pages follow one URL prefix.

The three original custom stores (beautyharbour.lk, hibeauty.lk, watsans.lk) keep their
own modules. A store added from Settings uses this one: the product URL prefix comes
from the store row (``custom_product_prefix``), the page is read from its JSON-LD data
and, when that holds no price, from the visible "Rs 1,234" price. Both parsers already
exist in ``custom/base.py``; this module only chooses between them per page.
"""

from __future__ import annotations

from collections import Counter
from typing import Any, Callable, Iterable

from product_intel.extract.custom.base import (
    parse_jsonld_page,
    parse_visible_page,
    read_custom_pages,
    read_tracked_urls,
)
from product_intel.models import ExtractionResult, StoreConfig
from product_intel.normalise import slugify
from product_intel.polite_http import PoliteHttp
from product_intel.sitemap import rules_for_store


def _distinct(offers: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Some sites give every flavour of a product the same SKU; the title tells them apart."""
    keys = Counter((o.get("external_product_id"), o.get("variant_key")) for o in offers)
    out: dict[tuple[Any, Any], dict[str, Any]] = {}
    for offer in offers:
        key = (offer.get("external_product_id"), offer.get("variant_key"))
        if keys[key] > 1:
            offer = {**offer, "variant_key": slugify(offer.get("title"))}
        out.setdefault((offer.get("external_product_id"), offer.get("variant_key")), offer)
    return list(out.values())


def parse_auto(html: str, url: str, store: StoreConfig) -> tuple[list[dict[str, Any]], bool]:
    """JSON-LD first; the visible price only when JSON-LD gave no priced offer."""
    offers, priced = parse_jsonld_page(html, url, store)
    offers = _distinct(offers)
    if offers and priced:
        return offers, True
    visible, visible_priced = parse_visible_page(html, url, store)
    if visible_priced:
        return visible, True
    # Nothing priced either way: keep the JSON-LD offers (they carry title, brand,
    # stock) so the page is still recorded, flagged as unpriced.
    return (offers or visible), False


PARSER = parse_auto


def read(
    client: PoliteHttp,
    store: StoreConfig,
    *,
    scope: str = "full_catalogue",
    brand_allowlist: Iterable[str] | None = None,
    stop_requested: Callable[[], bool] | None = None,
    page_limit: int | None = None,
) -> ExtractionResult:
    rules = rules_for_store(store)
    if rules is None:
        result = ExtractionResult(store_domain=store.domain, route=store.extraction_route, scope=scope)
        result.status = "failed"
        result.add_error(
            "setup",
            "This store has no product URL prefix yet. Set it on the store (for example "
            "'product' for /product/some-name), then scan again.",
        )
        return result
    return read_custom_pages(
        client,
        store,
        rules,
        parse_auto,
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
        parse_auto,
        stop_requested=stop_requested,
        page_limit=page_limit,
    )
