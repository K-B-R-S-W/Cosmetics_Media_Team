"""WooCommerce Store API reader, including variable products."""

from __future__ import annotations

import json
from typing import Any, Callable

from product_intel.models import ExtractionResult, StoreConfig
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
from product_intel.offer_status import is_preorder
from product_intel.polite_http import PoliteHttp

PER_PAGE = 100
FEED_MAX_BYTES = 40_000_000


def _base(store: StoreConfig) -> str:
    return store.base_url.rstrip("/")


def _money(value: Any, minor_unit: int) -> float | None:
    try:
        return round(int(value) / (10 ** int(minor_unit)), 2)
    except (TypeError, ValueError):
        return None


def _count(value: Any) -> int | None:
    """The published stock count, or None when the store publishes none."""
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def _attr_text(product: dict[str, Any]) -> str:
    parts = []
    for attribute in product.get("attributes") or []:
        if not isinstance(attribute, dict):
            continue
        name = str(attribute.get("name") or "").strip()
        terms = [
            str(term.get("name") or "").strip()
            for term in (attribute.get("terms") or [])
            if isinstance(term, dict)
        ]
        if name and terms:
            parts.append(f"{name}: {', '.join(terms)}")
    return "|".join(parts)


def _gtin_of(product: dict[str, Any]) -> str | None:
    for key in ("gtin", "global_unique_id", "barcode"):
        value = product.get(key)
        valid = valid_gtin(value)
        if valid:
            return valid
    return None


def _offer_row(
    store: StoreConfig,
    product: dict[str, Any],
    *,
    variant: dict[str, Any] | None = None,
    parent: dict[str, Any] | None = None,
) -> dict[str, Any]:
    source = variant or product
    parent = parent or product
    prices = source.get("prices") or {}
    minor = int(prices.get("currency_minor_unit", 2) or 0)
    price = _money(prices.get("price"), minor)
    regular = _money(prices.get("regular_price"), minor)
    sale = _money(prices.get("sale_price"), minor)
    if sale is not None and regular is not None and sale >= regular:
        sale = None
    effective = effective_price(regular, sale)
    if effective is None and price is not None:
        regular = price
        effective = price
    currency = str(prices.get("currency_code") or "LKR").upper()
    title = clean_text(parent.get("name"))
    variant_title = ""
    if variant:
        attrs = [
            f"{attribute.get('name')}: {attribute.get('option')}"
            for attribute in (variant.get("attributes") or [])
            if isinstance(attribute, dict) and attribute.get("name")
        ]
        variant_title = ", ".join(attrs)
    size_source = variant_title or title
    sizes = parse_sizes(size_source) or parse_sizes(title)
    size = primary_size(sizes)
    features = title_features(title)
    brand_raw = infer_brand_raw(
        title,
        (product.get("brands") or [{}])[0].get("name") if product.get("brands") else None,
        store_label=store.display_name,
        brand_source=store.brand_source,
    )
    image = (source.get("images") or parent.get("images") or [{}])[0]
    permalink = str(parent.get("permalink") or "")
    barcode = str(
        source.get("global_unique_id")
        or source.get("gtin")
        or source.get("barcode")
        or ""
    ).strip() or None
    return {
        "store_domain": store.domain,
        "external_product_id": str(parent.get("id") or ""),
        "external_variant_id": str(variant.get("id") or "") if variant else "",
        "variant_key": str(variant.get("id") or "") if variant else "",
        "handle": str(parent.get("slug") or ""),
        "title": title,
        "brand_raw": brand_raw,
        "product_type": str((parent.get("categories") or [{}])[0].get("name") or "") or None,
        "barcode_raw": barcode,
        "gtin": gtin_from_sku(source.get("sku")) or _gtin_of(source),
        "manufacturer_code": None,
        "variant_text": variant_title or None,
        "sku": str(source.get("sku") or "").strip() or None,
        "size_text": size["text"] if size else None,
        "size_value": size["value"] if size else None,
        "size_unit": size["unit"] if size else None,
        "country_edition": features["edition"],
        "source_url": permalink,
        "image_url": image.get("src") if isinstance(image, dict) else None,
        "regular_price_text": str(regular) if regular is not None else None,
        "sale_price_text": str(sale) if sale is not None else None,
        "original_price_text": str(prices.get("price")) if prices.get("price") is not None else None,
        "currency": currency,
        "price_lkr": price if currency == "LKR" else None,
        "compare_at_lkr": regular if currency == "LKR" else None,
        "effective_price_lkr": effective if currency == "LKR" else None,
        "stock_state": stock_state(source.get("is_in_stock")),
        "stock_source": "feed",
        "low_stock_left": _count(source.get("low_stock_remaining")),
        "preorder_tag": is_preorder(
            None, [tag.get("name") for tag in parent.get("tags") or [] if isinstance(tag, dict)]
        ),
        "extraction_route": store.extraction_route,
        "attributes": _attr_text(parent),
    }


def _read_json(client: PoliteHttp, url: str) -> tuple[Any, Any]:
    response = client.fetch(url, cap=FEED_MAX_BYTES)
    if not response.ok:
        return None, response
    try:
        return json.loads(response.text), response
    except (ValueError, TypeError):
        response.error_class = "parse"
        response.error = "Store API response was not valid JSON"
        return None, response


def read_store(
    client: PoliteHttp,
    store: StoreConfig,
    *,
    scope: str = "full_catalogue",
    page_limit: int = 100,
    stop_requested: Callable[[], bool] | None = None,
) -> ExtractionResult:
    base = _base(store)
    result = ExtractionResult(store_domain=store.domain, route=store.extraction_route, scope=scope)
    result.status = ""
    offers: list[dict[str, Any]] = []
    products_read = 0
    seen_product_ids: set[str] = set()
    expected_products: int | None = None
    total_pages = 1
    page = 1
    ended = False
    variant_errors = 0

    while page <= max(1, min(total_pages, page_limit)):
        if stop_requested and stop_requested():
            result.status = "partial"
            result.add_error("stopped", "scan stop requested")
            break
        url = f"{base}/wp-json/wc/store/v1/products?per_page={PER_PAGE}&page={page}"
        payload, response = _read_json(client, url)
        result.pages_attempted += 1
        if payload is None:
            if getattr(response, "blocked", False):
                result.status = "blocked"
                result.http_status = response.status
                result.error_class = response.error_class
                result.add_error(response.error_class or "blocked", response.error or "blocked", url=url)
            else:
                result.status = "failed" if not offers else "partial"
                result.http_status = getattr(response, "status", None)
                result.error_class = getattr(response, "error_class", "fetch")
                result.add_error(result.error_class or "fetch", getattr(response, "error", "fetch failed"), url=url)
            break
        if not isinstance(payload, list):
            result.status = "failed" if not offers else "partial"
            result.error_class = "format"
            result.add_error("format", "Store API page is not a list", url=url)
            break

        result.pages_read += 1
        if page == 1:
            try:
                expected_products = int(response.headers.get("x-wp-total"))
            except (TypeError, ValueError):
                expected_products = None
            try:
                total_pages = int(response.headers.get("x-wp-totalpages") or 1)
            except (TypeError, ValueError):
                total_pages = 1

        for product in payload:
            if not isinstance(product, dict):
                continue
            product_id = str(product.get("id") or "")
            if product_id:
                if product_id in seen_product_ids:
                    continue
                seen_product_ids.add(product_id)
                products_read += 1
            variations = product.get("variations") or []
            if product.get("type") == "variable" or variations:
                variation_rows = []
                variation_ids = []
                for variation in variations:
                    if isinstance(variation, dict) and variation.get("id"):
                        variation_ids.append(str(variation["id"]))
                if not variation_ids:
                    detail, detail_response = _read_json(
                        client, f"{base}/wp-json/wc/store/v1/products/{product.get('id')}"
                    )
                    result.pages_attempted += 1
                    if isinstance(detail, dict):
                        result.pages_read += 1
                        variation_ids = [
                            str(item.get("id"))
                            for item in (detail.get("variations") or [])
                            if isinstance(item, dict) and item.get("id")
                        ]
                for variation_id in variation_ids:
                    variation, variation_response = _read_json(
                        client, f"{base}/wp-json/wc/store/v1/products/{variation_id}"
                    )
                    result.pages_attempted += 1
                    if not isinstance(variation, dict):
                        variant_errors += 1
                        result.add_error(
                            getattr(variation_response, "error_class", "variation"),
                            getattr(variation_response, "error", "variation read failed"),
                            url=f"{base}/wp-json/wc/store/v1/products/{variation_id}",
                        )
                        continue
                    result.pages_read += 1
                    if "name" not in variation:
                        variation["name"] = product.get("name")
                    variation_rows.append(_offer_row(store, variation, variant=variation, parent=product))
                offers.extend(variation_rows)
            else:
                offers.append(_offer_row(store, product))
        if not payload or len(payload) < PER_PAGE:
            ended = True
            break
        page += 1

    if result.status not in ("blocked", "failed", "partial"):
        if (
            ended
            and expected_products is not None
            and products_read == expected_products
            and variant_errors == 0
        ):
            result.status = "complete"
        else:
            result.status = "partial"
    result.expected_records = expected_products
    result.records_read = len(offers)
    result.offers = offers
    if offers:
        priced = sum(1 for row in offers if row.get("effective_price_lkr") is not None)
        result.price_parse_rate = round(priced * 100.0 / len(offers), 2)
    return result
