"""Read ONE saved listing for "Check price": direct first, Bright Data second.

A read answers with one of: ``price_read``, ``listing_gone`` (404), ``blocked``
or ``failed``. Nothing here writes a price, and nothing here ever reports a
listing as gone because a body was merely unexpected.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, replace
from typing import Any, Callable
from urllib.parse import quote, urlsplit

from product_intel import brightdata_fallback as bd
from product_intel import feed_checkpoints
from product_intel.extract import shopify, woocommerce
from product_intel.extract.custom import beautyharbour, hibeauty, watsans
from product_intel.models import StoreConfig
from product_intel.normalise import effective_price, stock_state
from product_intel.polite_http import SHOPIFY_FEED_MAX_RETRIES, PoliteHttp

PRICE_READ = "price_read"
GONE = "listing_gone"
BLOCKED = "blocked"
FAILED = "failed"

PAGE_MAX_BYTES = 8_000_000
CUSTOM_MODULES = {
    "beautyharbour.lk": beautyharbour,
    "watsans.lk": watsans,
    "hibeauty.lk": hibeauty,
}


# --------------------------------------------------------------- validators ----
# One per body type. Each returns the document, or None for anything unexpected.


def _json_object(text: str) -> dict | None:
    try:
        value = json.loads(text)
    except (TypeError, ValueError):
        return None
    return value if isinstance(value, dict) else None


def decode_product_js(text: str) -> dict | None:
    """Shopify /products/<handle>.js. Prices are integer cents."""
    document = _json_object(text)
    variants = (document or {}).get("variants")
    if not isinstance(variants, list) or not variants:
        return None
    for variant in variants:
        if not isinstance(variant, dict) or not variant.get("id"):
            return None
        price = variant.get("price")
        if not isinstance(price, int) or isinstance(price, bool):
            return None
    return document


def decode_search_json(text: str) -> list | None:
    """Shopify /search/suggest.json. An empty list is a real "no results"."""
    document = _json_object(text) or {}
    try:
        products = document["resources"]["results"]["products"]
    except (KeyError, TypeError):
        return None
    return products if isinstance(products, list) else None


def decode_woo_item(text: str) -> dict | None:
    """WooCommerce Store API single product or variation."""
    document = _json_object(text)
    prices = (document or {}).get("prices")
    if not document or not document.get("id") or not isinstance(prices, dict):
        return None
    if not prices.get("currency_code") or "currency_minor_unit" not in prices:
        return None
    return document


def decode_woo_list(text: str) -> list | None:
    """WooCommerce Store API product search. An empty list is a real "no results"."""
    try:
        items = json.loads(text)
    except (TypeError, ValueError):
        return None
    if not isinstance(items, list):
        return None
    for item in items:
        if not isinstance(item, dict) or not item.get("id") or not item.get("name"):
            return None
    return items


def html_decoder(
    parser: Callable, url: str, store: StoreConfig
) -> Callable[[str], list | None]:
    """A custom store page: valid only when the store's own parser finds a price."""

    def decode(text: str) -> list | None:
        offers, priced = parser(text, url, store)
        return offers if priced else None

    return decode


# ------------------------------------------------------------------ results ----


@dataclass
class Read:
    status: str
    document: Any = None
    method: str = bd.METHOD_DIRECT
    message: str | None = None
    retry_after_sec: float | None = None


def transport_for(
    store: StoreConfig,
    client: PoliteHttp,
    *,
    db: Any,
    stop_check: Callable[[], bool] | None = None,
    sleep: Callable[[float], None] | None = None,
    session: Any = None,
) -> bd.BrightDataTransport | None:
    """The paid fallback for one store, or None when it may not be used."""
    config = bd.settings()
    is_shopify = store.extraction_route.startswith("shopify_feed")
    if not is_shopify:
        # "All Shopify" must not make a Woo or custom host eligible by accident:
        # those need to be named in the HOSTS list.
        config = replace(config, all_shopify=False)
    host = urlsplit(store.feed_origin or store.base_url).netloc.lower()
    if not config.configured or not bd.host_allowed(host, config, is_own=store.is_own):
        return None
    transport = bd.BrightDataTransport(
        store_id=store.id,
        db=db,
        config=config,
        stop_check=stop_check,
        is_own=store.is_own,
        sleep=sleep,
        session=session,
    )
    feed_pass = (
        feed_checkpoints.feed_pass_for(is_own=store.is_own, route=store.extraction_route)
        if is_shopify
        else "full_catalogue"
    )
    plan = bd.plan(
        store_id=store.id,
        feed_pass=feed_pass,
        host=host,
        client=client,
        db=db,
        is_own=store.is_own,
    )
    if plan.start_with_brightdata:
        transport.activate(bd.TRIGGER_RECENT_BLOCK)
    return transport


def read_document(
    client: PoliteHttp,
    transport: bd.BrightDataTransport | None,
    url: str,
    decode: Callable[[str], Any],
) -> Read:
    """One body, through the direct path and then (only if allowed) Bright Data."""
    client.set_host_retry_limit(urlsplit(url).netloc, SHOPIFY_FEED_MAX_RETRIES)
    allowed, reason = client.robots_allowed(url)
    if not allowed:
        # Bright Data is a transport for rate limits, never a way around robots.
        if client._robots_block_class(url) == "http_429_cooldown":  # noqa: SLF001
            return Read(BLOCKED, message="rate limited")
        return Read(FAILED, message=reason or "not allowed by robots.txt")

    if transport is None or not transport.active:
        response = client.fetch(url, cap=PAGE_MAX_BYTES)
        if response.ok:
            document = decode(response.text)
            if document is None:
                return Read(FAILED, message="the store answered with an unexpected body")
            return Read(PRICE_READ, document=document)
        if response.status in (404, 410):
            return Read(GONE, message=f"HTTP {response.status}")
        limited = response.status == 429 or response.error_class == "http_429_cooldown"
        wait = response.retry_after_sec or response.cooldown_wait_sec
        if not (
            transport is not None
            and transport.can_switch(response)
            and transport.can_spend()
        ):
            if limited or response.blocked:
                return Read(
                    BLOCKED,
                    message=response.error_class or "blocked",
                    retry_after_sec=wait,
                )
            return Read(FAILED, message=response.error_class or "fetch failed")
        transport.activate(bd.TRIGGER_AFTER_RETRY)
    elif not transport.can_spend():
        return Read(BLOCKED, message=transport.spend_refusal_note())

    result = transport.fetch_document(url, decode)
    if result.failure:
        status = BLOCKED if result.failure in (bd.REASON_BUDGET, bd.REASON_RESERVE) else FAILED
        return Read(status, method=bd.METHOD_BRIGHTDATA, message=result.message)
    return Read(PRICE_READ, document=result.document, method=bd.METHOD_BRIGHTDATA)


# ------------------------------------------------------------------ listings ----


def _price_fields(
    price: float | None, compare_at: float | None, available: Any
) -> dict[str, Any]:
    regular, sale = shopify._price_parts(price, compare_at)  # noqa: SLF001
    return {
        "price_lkr": price,
        "compare_at_lkr": compare_at,
        "effective_price_lkr": effective_price(regular, sale),
        "regular_price_text": str(regular) if regular is not None else None,
        "sale_price_text": str(sale) if sale is not None else None,
        "original_price_text": str(price) if price is not None else None,
        "stock_state": stock_state(available),
    }


_ROW_PRICE_KEYS = (
    "price_lkr",
    "compare_at_lkr",
    "effective_price_lkr",
    "regular_price_text",
    "sale_price_text",
    "original_price_text",
    "stock_state",
)


@dataclass
class Listing:
    """The variants one product URL showed: variant id/key -> price fields."""

    read: Read
    variants: dict[str, dict[str, Any]]


def shopify_url(store: StoreConfig, handle: str) -> str:
    base = (store.feed_origin or store.base_url).rstrip("/")
    return f"{base}/products/{quote(handle, safe='-_~%')}.js?country=LK"


def read_shopify(
    client: PoliteHttp,
    transport: bd.BrightDataTransport | None,
    store: StoreConfig,
    handle: str,
) -> Listing:
    read = read_document(client, transport, shopify_url(store, handle), decode_product_js)
    variants: dict[str, dict[str, Any]] = {}
    if read.status == PRICE_READ:
        for variant in read.document["variants"]:
            compare = variant.get("compare_at_price")
            variants[str(variant["id"])] = _price_fields(
                round(variant["price"] / 100, 2),
                round(compare / 100, 2) if isinstance(compare, int) and compare else None,
                variant.get("available"),
            )
    return Listing(read, variants)


def read_woo(
    client: PoliteHttp,
    transport: bd.BrightDataTransport | None,
    store: StoreConfig,
    product_id: str,
) -> Listing:
    """``product_id`` is the variation id for a variable product."""
    base = store.base_url.rstrip("/")
    url = f"{base}/wp-json/wc/store/v1/products/{quote(product_id, safe='')}"
    read = read_document(client, transport, url, decode_woo_item)
    variants: dict[str, dict[str, Any]] = {}
    if read.status == PRICE_READ:
        row = woocommerce._offer_row(store, read.document)  # noqa: SLF001
        if str(row.get("currency")) != "LKR" or row.get("effective_price_lkr") is None:
            read = Read(FAILED, method=read.method, message="no LKR price")
        else:
            variants[product_id] = {key: row.get(key) for key in _ROW_PRICE_KEYS}
    return Listing(read, variants)


def read_custom(
    client: PoliteHttp,
    transport: bd.BrightDataTransport | None,
    store: StoreConfig,
    url: str,
) -> Listing:
    module = CUSTOM_MODULES.get(store.domain)
    if module is None:
        return Listing(Read(FAILED, message="no parser for this store"), {})
    read = read_document(client, transport, url, html_decoder(module.PARSER, url, store))
    variants: dict[str, dict[str, Any]] = {}
    if read.status == PRICE_READ:
        for row in read.document:
            if str(row.get("currency")) == "LKR" and row.get("effective_price_lkr") is not None:
                variants[str(row.get("variant_key") or "")] = {
                    key: row.get(key) for key in _ROW_PRICE_KEYS
                }
        if not variants:
            read = Read(FAILED, method=read.method, message="no LKR price")
    return Listing(read, variants)
