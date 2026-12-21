"""Shopify public-feed and per-product .js readers."""

from __future__ import annotations

import json
import logging
import re
from typing import Any, Callable, Iterable
from urllib.parse import urlsplit

from product_intel import brightdata_fallback
from product_intel.models import ExtractionResult, StoreConfig
from product_intel.offer_status import is_preorder
from product_intel.normalise import (
    clean_text,
    effective_price,
    gtin_from_sku,
    infer_brand_raw,
    parse_sizes,
    primary_size,
    stock_state,
    title_features,
    valid_gtin,
)
from product_intel.polite_http import (
    SHOPIFY_FEED_MAX_RETRIES,
    PoliteHttp,
    shopify_feed_interval_sec,
)

FEED_LIMIT = 250
FEED_MAX_BYTES = 40_000_000

logger = logging.getLogger(__name__)


def _page_url(feed_base: str, page: int, country: str | None) -> str:
    """The products.json URL for one page, in the same shape for resume or first read."""
    url = f"{feed_base}/products.json?limit={FEED_LIMIT}&page={max(1, int(page))}"
    if country:
        url += f"&country={country.upper()}"
    return url


def _public_base(store: StoreConfig) -> str:
    if store.is_own:
        return f"https://{store.domain}"
    return store.base_url.rstrip("/")


def _feed_base(store: StoreConfig) -> str:
    return (store.feed_origin or store.base_url).rstrip("/")


def _next_link(headers: dict[str, str]) -> str | None:
    value = headers.get("link") or ""
    match = re.search(r'<([^>]+)>\s*;\s*rel="?next"?', value, re.I)
    return match.group(1) if match else None


def _price_parts(price: float | None, compare_at: float | None) -> tuple[float | None, float | None]:
    if price is None:
        return None, None
    if compare_at is not None and compare_at > price:
        return compare_at, price
    return price, None


def _money(value: Any) -> float | None:
    try:
        return round(float(value), 2)
    except (TypeError, ValueError):
        return None


def _image_url(product: dict[str, Any], variant: dict[str, Any] | None = None) -> str | None:
    """The product picture, from whichever shape this feed actually uses.

    CHECKPOINT 17: every Shopify competitor stored ZERO image URLs while the
    non-Shopify stores were at ~100%. The cause is the feed shape, not the column:
    a live ``/products.json`` product has NO ``image`` key at all. It carries an
    ``images`` LIST instead, and each entry looks like
    ``{"id", "product_id", "position", "src", "variant_ids", "width", "height", ...}``.
    The old code read only ``product["image"]["src"]``, so it silently produced None
    for every row of every Shopify store.

    Order, first hit wins:

      1. ``product["image"]["src"]``      older feeds and the existing fixture
      2. ``variant["featured_image"]["src"]``  present on some feeds (often null)
      3. the ``images`` entry whose ``variant_ids`` CONTAINS this variant id
      4. ``product["images"][0]["src"]``  the product's default picture

    It never raises: every access is guarded, and a missing, null or oddly shaped
    field simply falls through to the next step. The value is the URL string exactly
    as the feed gave it — this module performs no fetch, resize or proxy.
    """

    def _src(value: Any) -> str | None:
        if isinstance(value, dict):
            src = value.get("src")
            return src if isinstance(src, str) and src.strip() else None
        return None

    first = _src(product.get("image"))
    if first:
        return first

    if isinstance(variant, dict):
        featured = _src(variant.get("featured_image"))
        if featured:
            return featured

        variant_id = variant.get("id")
        images = product.get("images")
        if isinstance(images, list) and variant_id is not None:
            for entry in images:
                if not isinstance(entry, dict):
                    continue
                ids = entry.get("variant_ids")
                if isinstance(ids, list) and variant_id in ids:
                    matched = _src(entry)
                    if matched:
                        return matched

    # The first entry with a usable src: a malformed head entry must not hide the rest.
    images = product.get("images")
    if isinstance(images, list):
        for entry in images:
            fallback = _src(entry)
            if fallback:
                return fallback

    return None


def _variant_row(
    store: StoreConfig,
    product: dict[str, Any],
    variant: dict[str, Any],
) -> dict[str, Any]:
    title = clean_text(product.get("title"))
    variant_title = clean_text(variant.get("title"))
    size_source = variant_title if variant_title.lower() != "default title" else title
    sizes = parse_sizes(size_source) or parse_sizes(title)
    size = primary_size(sizes)
    features = title_features(title, product.get("vendor"))
    price = _money(variant.get("price"))
    compare_at = _money(variant.get("compare_at_price"))
    regular, sale = _price_parts(price, compare_at)
    barcode = str(variant.get("barcode") or "").strip()
    sku_value = str(variant.get("sku") or "").strip()
    # v4 evidence: a checksum-valid GTIN in the SKU wins; the barcode field is the
    # fallback. Some stores keep the barcode only in the SKU.
    gtin = gtin_from_sku(sku_value) or valid_gtin(barcode)
    if gtin and not barcode:
        barcode = gtin
    brand_raw = infer_brand_raw(
        title,
        product.get("vendor"),
        store_label=store.display_name,
        brand_source=store.brand_source,
    )
    public_base = _public_base(store)
    handle = str(product.get("handle") or "")
    return {
        "store_domain": store.domain,
        "external_product_id": str(product.get("id") or ""),
        "external_variant_id": str(variant.get("id") or ""),
        "variant_key": str(variant.get("id") or ""),
        "handle": handle,
        "title": title,
        "brand_raw": brand_raw or str(product.get("vendor") or "") or None,
        "product_type": str(product.get("product_type") or "") or None,
        "barcode_raw": barcode or None,
        "gtin": gtin,
        "manufacturer_code": None,
        "variant_text": None if variant_title.lower() == "default title" else variant_title,
        "sku": sku_value or None,
        "size_text": size["text"] if size else None,
        "size_value": size["value"] if size else None,
        "size_unit": size["unit"] if size else None,
        "country_edition": features["edition"],
        "source_url": f"{public_base}/products/{handle}" if handle else public_base,
        # CHECKPOINT 17: was product["image"]["src"] only, which a live feed does not
        # carry. The helper walks the real shapes and prefers this variant's picture.
        "image_url": _image_url(product, variant),
        "regular_price_text": str(regular) if regular is not None else None,
        "sale_price_text": str(sale) if sale is not None else None,
        "original_price_text": str(variant.get("price")) if variant.get("price") is not None else None,
        "currency": "LKR",
        "price_lkr": price,
        "compare_at_lkr": compare_at,
        "effective_price_lkr": effective_price(regular, sale),
        "stock_state": stock_state(variant.get("available")),
        "stock_source": "country_lk_feed" if store.is_own else "feed",
        "preorder_tag": is_preorder(None, product.get("tags")),
        "extraction_route": store.extraction_route,
    }


def _product_row(store: StoreConfig, product: dict[str, Any], variants: list[dict]) -> dict[str, Any]:
    handle = str(product.get("handle") or "")
    public_base = _public_base(store)
    brand_raw = infer_brand_raw(
        product.get("title"),
        product.get("vendor"),
        store_label=store.display_name,
        brand_source=store.brand_source,
    )
    return {
        "external_product_id": str(product.get("id") or ""),
        "handle": handle,
        "title": str(product.get("title") or ""),
        "vendor": str(product.get("vendor") or "") or None,
        "brand_raw": brand_raw,
        "product_type": str(product.get("product_type") or "") or None,
        "source_url": f"{public_base}/products/{handle}" if handle else public_base,
        # CHECKPOINT 17: a product has no single variant here, so this is the product's
        # own first picture (the same helper, without a variant to prefer).
        "image_source_url": _image_url(product),
        "variants": variants,
    }


def read_feed(
    client: PoliteHttp,
    store: StoreConfig,
    *,
    scope: str = "full_catalogue",
    country: str | None = None,
    page_limit: int = 100,
    stop_requested: Callable[[], bool] | None = None,
    start_page: int = 1,
    checkpoint: Callable[[dict[str, Any]], None] | None = None,
    fallback: Any = None,
    fresh_start: bool = False,
) -> ExtractionResult:
    """Read products.json until a short/empty page.

    ``country="LK"`` is used only by the caller for our own store. A stopped or
    page-limited read is Partial; an ended pagination is Complete.

    Resume: ``start_page`` is the page the previous attempt was refused on, and
    ``checkpoint`` is called after every page that was read with the page the
    NEXT request would use. On a 429 the cursor therefore points at the refused
    page, never past it: the refused page was not read.

    ``fallback`` is an optional ``brightdata_fallback.BrightDataTransport``. It
    is used ONLY when the direct path answered 429 after the full Retry-After and
    its single permitted retry was refused too (the transport decides, via
    ``can_switch``), or when the caller has already marked it active. Pagination,
    the checkpoint and the end-of-catalogue rules stay here: both transports hand
    this loop a page of products, or a reason why they cannot.

    ``fresh_start`` says this scan had no usable cursor. An empty page 1 then is
    a feed we could not read, not a catalogue that ended: Blocked, cursor
    untouched. (An empty later page is still the natural end.)

    Pacing: the feed host is put on the Shopify interval (30 s by default)
    BEFORE the first request, so robots.txt, the first products.json page, every
    pagination URL, the country=LK variants and any 429 retry all share it. The
    interval is read from PRODUCT_INTEL_SHOPIFY_FEED_INTERVAL_SEC and applies to
    this one hostname only.

    A 429 is retried at most SHOPIFY_FEED_MAX_RETRIES times. If the retry is
    refused too, the store stops right there and is reported as rate-limited
    (blocked) rather than partial, so the UI can say why it stopped. Products
    already read are kept either way.
    """
    feed_base = _feed_base(store)
    # Pacing is set before anything else: the robots.txt request this client
    # makes on the first fetch is the earliest request to this host, and it must
    # already be inside the 30 s spacing.
    feed_host = urlsplit(feed_base).netloc.lower()
    client.set_host_interval_override(feed_host, shopify_feed_interval_sec())
    client.set_host_retry_limit(feed_host, SHOPIFY_FEED_MAX_RETRIES)
    result = ExtractionResult(
        store_domain=store.domain,
        route=store.extraction_route,
        scope=scope,
    )
    result.status = ""
    products: list[dict] = []
    product_ids: set[str] = set()
    page = max(1, int(start_page))
    next_url = _page_url(feed_base, page, country)
    ended = False

    def _save_checkpoint(next_page: int, *, refused: bool) -> None:
        """Persist the cursor. Never lets a bookkeeping failure fail the read."""
        if checkpoint is None:
            return
        try:
            checkpoint(
                {
                    "next_page": max(1, int(next_page)),
                    "pages_read": result.pages_read,
                    "products_read": len(products),
                    "refused": refused,
                }
            )
        except Exception:  # noqa: BLE001 - a cursor must never break a scan
            logger.warning("feed checkpoint callback failed", exc_info=True)

    def _extend(page_products: list[dict]) -> None:
        """Append one page, dropping product ids already read in this pass.

        Direct and fallback pages can overlap when a block lands mid-catalogue,
        and a resumed catalogue is still one catalogue: an id is kept once.
        Products without an id cannot be compared, so they are kept as they are.
        """
        for product in page_products:
            identifier = (
                str(product.get("id") or "") if isinstance(product, dict) else ""
            )
            if identifier:
                if identifier in product_ids:
                    continue
                product_ids.add(identifier)
            products.append(product)

    def _on_page_read(
        page_no: int,
        page_products: list[dict],
        method: str,
        link_next: str | None,
    ) -> tuple[bool, str | None]:
        """Count one read page and say where the next request goes."""
        if fallback is not None:
            fallback.note_page(page_no, method)
        result.pages_read += 1
        _extend(page_products)
        if not page_products or len(page_products) < FEED_LIMIT:
            # The last page is a read page too. If the process dies before the
            # Complete run clears the cursor, the next attempt starts past the
            # catalogue and finishes instead of re-reading the final page.
            _save_checkpoint(page_no + 1, refused=False)
            return True, None
        if link_next and urlsplit(link_next).netloc.lower() == urlsplit(feed_base).netloc.lower():
            # A Link header may jump, but the cursor still records the next
            # ordinal page: that is what a resumed scan can reconstruct.
            return False, link_next
        return False, _page_url(feed_base, page_no + 1, country)

    while next_url and page <= page_limit:
        if stop_requested and stop_requested():
            # A stop between pages leaves the stored cursor exactly where the
            # last read page put it: this scan neither advances nor clears it.
            result.status = "partial"
            result.add_error("stopped", "scan stop requested")
            break
        result.pages_attempted += 1
        requested_page = page
        link_next: str | None = None

        if fallback is not None and fallback.active:
            # A stop is honoured between pages; an in-flight provider call cannot
            # be cancelled, so a stop during one is only seen when it returns.
            page_result = fallback.fetch_page(requested_page, next_url)
            if page_result.failure == brightdata_fallback.REASON_STOPPED:
                result.status = "partial"
                result.error_class = "stopped"
                result.add_error("stopped", page_result.message or "scan stop requested")
                break
            if page_result.failure == brightdata_fallback.REASON_PAGE_CAP:
                # Partial, never Complete: the catalogue is longer than the cap.
                # The cursor already points at this unread page, so it is kept.
                result.status = "partial"
                result.error_class = page_result.failure
                result.add_error(
                    page_result.failure,
                    page_result.message or "Bright Data page cap reached",
                )
                if products:
                    result.notes.append(
                        f"kept {len(products)} products read before the page cap"
                    )
                break
            if page_result.failure == brightdata_fallback.REASON_SNAPSHOT_TIMEOUT:
                # The provider took the page synchronously (202) and its snapshot
                # did not become ready before the page/job budget. That is a
                # deadline, not a broken feed: keep what was read, point the
                # cursor at this unread page and end Partial so the next scan
                # resumes exactly here. The transport stopped well before the
                # hard deadline, so the checkpoint write has time to land.
                result.status = "partial"
                result.error_class = page_result.failure
                result.add_error(
                    page_result.failure,
                    page_result.message or "Bright Data snapshot timed out",
                    url=next_url,
                )
                _save_checkpoint(requested_page, refused=True)
                if products:
                    result.notes.append(
                        f"kept {len(products)} products read before the snapshot deadline"
                    )
                break
            if page_result.failure in (
                brightdata_fallback.REASON_BUDGET,
                brightdata_fallback.REASON_RESERVE,
            ):
                # A spend guard is not a broken feed: keep what was read, keep
                # the cursor on this unread page and end Partial with the reason.
                result.status = "partial"
                result.error_class = page_result.failure
                result.add_error(
                    page_result.failure,
                    page_result.message or "Bright Data budget reached",
                )
                result.notes.append(
                    page_result.message or "Bright Data budget reached"
                )
                if products:
                    result.notes.append(
                        f"kept {len(products)} products read before the budget was reached"
                    )
                break
            if page_result.failure:
                # No retry and no silent direct fallback: the store is blocked
                # with an explicit provider reason and keeps every product read.
                result.status = "blocked"
                result.error_class = page_result.failure
                result.add_error(
                    page_result.failure,
                    page_result.message or "Bright Data fallback failed",
                    url=next_url,
                )
                _save_checkpoint(requested_page, refused=True)
                if products:
                    result.notes.append(
                        f"kept {len(products)} products read before the block"
                    )
                break
            page_products = page_result.products
            method = brightdata_fallback.METHOD_BRIGHTDATA
        else:
            response = client.fetch(next_url, cap=FEED_MAX_BYTES)
            if response.blocked:
                # The ONLY switch: a 429, the full Retry-After already honoured,
                # and the single permitted retry refused again. Timeouts, 5xx,
                # 403 and a cooldown deferral never match.
                if (
                    fallback is not None
                    and not fallback.active
                    and fallback.can_switch(response)
                ):
                    if fallback.can_spend():
                        # The refused page is where the cursor points; the
                        # fallback reads that same page, so nothing is re-paid.
                        _save_checkpoint(requested_page, refused=True)
                        fallback.activate(brightdata_fallback.TRIGGER_AFTER_RETRY)
                        result.notes.append(
                            "switching to Bright Data fallback for the refused page"
                        )
                        if not store.is_own:
                            logger.info(
                                "bright data fallback: store=%s page=%d credits_left=%s",
                                store.domain,
                                requested_page,
                                fallback.credits_left,
                            )
                        # The provider retries the SAME page: one attempt, not two.
                        result.pages_attempted = max(0, result.pages_attempted - 1)
                        continue
                    # No budget for this competitor right now. Do not switch:
                    # the direct block below is the same Rate limited outcome as
                    # today, plus one honest note.
                    refusal = fallback.spend_refusal_note()
                    if refusal:
                        result.notes.append(refusal)
                # 429 and every other block land here. A rate-limited read that
                # had already collected pages must not be mistaken for a full
                # scan, so it stays "blocked" and keeps what it read instead of
                # being downgraded to "partial" like an ordinary fetch failure.
                result.status = "blocked"
                result.http_status = response.status
                result.error_class = response.error_class
                result.add_error(response.error_class or "blocked", response.error or "blocked", url=next_url)
                # The refused page, not the one after it: nothing was read here.
                _save_checkpoint(requested_page, refused=True)
                if response.retry_after_sec is not None:
                    result.notes.append(
                        f"rate limited: retry_after {response.retry_after_sec:g}s"
                    )
                if products:
                    result.notes.append(
                        f"kept {len(products)} products read before the block"
                    )
                break
            if not response.ok:
                if response.error_class == "stopped":
                    # A stop that landed during the 30 s spacing or a cooldown wait
                    # made no request at all and must not read as a failure.
                    result.status = "partial"
                    result.add_error("stopped", response.error or "scan stop requested")
                    break
                if response.error_class == "http_429_cooldown":
                    # A saved 429 window from an earlier scan refused this request
                    # before it was sent. That is a rate limit, not a fetch failure:
                    # report it as blocked so the store is not mistaken for broken,
                    # and keep anything read before it. The cursor stays on the page
                    # that was never requested.
                    result.status = "blocked"
                    result.http_status = response.status
                    result.error_class = "http_429_cooldown"
                    result.add_error(
                        "http_429_cooldown",
                        response.error or "host is inside a 429 cooldown",
                        url=next_url,
                    )
                    _save_checkpoint(requested_page, refused=True)
                    if response.cooldown_wait_sec is not None:
                        result.notes.append(
                            f"deferred: host cooldown {response.cooldown_wait_sec:g}s remaining"
                        )
                    if products:
                        result.notes.append(
                            f"kept {len(products)} products read before the block"
                        )
                    break
                result.status = "failed" if not products else "partial"
                result.http_status = response.status
                result.error_class = response.error_class
                result.add_error(response.error_class or "fetch", response.error or "fetch failed", url=next_url)
                break
            try:
                payload = json.loads(response.text)
                page_products = payload.get("products") if isinstance(payload, dict) else None
            except (ValueError, TypeError):
                result.status = "failed" if not products else "partial"
                result.error_class = "parse"
                result.add_error("parse", "products.json was not valid JSON", url=next_url)
                break
            if not isinstance(page_products, list):
                result.status = "failed" if not products else "partial"
                result.error_class = "format"
                result.add_error("format", "products.json has no products list", url=next_url)
                break
            link_next = _next_link(response.headers)
            method = brightdata_fallback.METHOD_DIRECT

        if not page_products and fresh_start and requested_page == 1:
            # A fresh scan has no cursor to fall back on, so an empty page 1 is
            # a feed we could not read, not a catalogue that ended. Nothing is
            # saved: the next attempt must still be a fresh one.
            result.status = "blocked"
            result.error_class = "empty_first_page"
            result.add_error(
                "empty_first_page",
                "page 1 was empty on a fresh scan",
                url=next_url,
            )
            break

        ended, next_url = _on_page_read(
            requested_page, page_products, method, link_next
        )
        if ended:
            break
        page += 1
        # Every page that was read advances the cursor, so a block on the NEXT
        # page does not re-pay this one.
        _save_checkpoint(page, refused=False)

    if result.status not in ("blocked", "failed", "partial"):
        result.status = "complete" if ended else "partial"
    if not ended and result.status == "complete":
        result.status = "partial"

    offers: list[dict] = []
    own_products: list[dict] = []
    for product in products:
        variants = [
            _variant_row(store, product, variant)
            for variant in (product.get("variants") or [])
            if isinstance(variant, dict)
        ]
        offers.extend(variants)
        if store.is_own:
            own_products.append(_product_row(store, product, variants))
    result.offers = offers
    result.own_products = own_products
    result.records_read = len(offers)
    if offers:
        priced = sum(1 for row in offers if row.get("effective_price_lkr") is not None)
        result.price_parse_rate = round(priced * 100.0 / len(offers), 2)
    if fallback is not None:
        # Per-page transport, credits spent and the budget left, for the scan row.
        result.retrieval = fallback.summary()
    return result


def read_product_js(
    client: PoliteHttp,
    store: StoreConfig,
    handle: str,
) -> dict[str, Any] | None:
    """Read one /products/<handle>.js document."""
    feed_base = _feed_base(store)
    url = f"{feed_base}/products/{handle}.js"
    response = client.fetch(url, cap=8_000_000)
    if not response.ok:
        return None
    try:
        payload = json.loads(response.text)
    except (ValueError, TypeError):
        return None
    if not isinstance(payload, dict):
        return None
    return payload


def read_own_barcodes(
    client: PoliteHttp,
    store: StoreConfig,
    handles: Iterable[str],
    *,
    stop_after_consecutive_failures: int = 3,
) -> dict[str, Any]:
    """Read .js for our handles and return variant_id -> barcode plus stats."""
    mapping: dict[str, dict[str, Any]] = {}
    stats = {
        "probed": 0,
        "http_ok": 0,
        "filled": 0,
        "valid_gtin": 0,
        "consecutive_failures": 0,
        "stopped_early": False,
        "errors": [],
    }
    failures = 0
    for handle in handles:
        stats["probed"] += 1
        payload = read_product_js(client, store, handle)
        if payload is None:
            failures += 1
            stats["consecutive_failures"] = failures
            if len(stats["errors"]) < 5:
                stats["errors"].append({"handle": handle, "error": "not readable"})
            if failures >= stop_after_consecutive_failures:
                stats["stopped_early"] = True
                break
            continue
        failures = 0
        stats["http_ok"] += 1
        for variant in payload.get("variants") or []:
            if not isinstance(variant, dict):
                continue
            variant_id = str(variant.get("id") or "")
            barcode = str(variant.get("barcode") or "").strip()
            mapping[variant_id] = {
                "barcode": barcode or None,
                "gtin": valid_gtin(barcode),
                "available": bool(variant.get("available")),
                "price": _money(variant.get("price")),
                "title": variant.get("title"),
            }
            if barcode:
                stats["filled"] += 1
                if valid_gtin(barcode):
                    stats["valid_gtin"] += 1
    stats["variants"] = len(mapping)
    return {"variants": mapping, "stats": stats}
