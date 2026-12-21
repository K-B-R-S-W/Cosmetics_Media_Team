"""Shared custom-store sitemap and page mechanics."""

from __future__ import annotations

import html as html_lib
import json
import re
import xml.etree.ElementTree as ET
from typing import Any, Callable, Iterable
from urllib.parse import urljoin, urlsplit

from product_intel.models import ExtractionResult, StoreConfig
from product_intel.normalise import (
    clean_text,
    effective_price,
    infer_brand_raw,
    parse_sizes,
    primary_size,
    stock_state,
    title_features,
    valid_gtin,
)
from product_intel.polite_http import PoliteHttp
from product_intel.sitemap import SitemapRules, filter_sitemap_urls

MAX_PAGE_BYTES = 6_000_000
MAX_SITEMAP_FETCHES = 10
SITEMAP_CANDIDATES = ("sitemap.xml", "sitemap_index.xml")

PRICE_RE = re.compile(r"(?:Rs\.?|LKR)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)", re.I)
H1_RE = re.compile(r"<h1[^>]*>(.*?)</h1>", re.S | re.I)
TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.S | re.I)
META_RE = re.compile(
    r'<meta[^>]+(?:property|name)=["\']([^"\']+)["\'][^>]+content=["\']([^"\']*)["\']',
    re.I,
)
LDJSON_RE = re.compile(
    r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
    re.S | re.I,
)
TAG_RE = re.compile(r"<[^>]+>")
SPACE_RE = re.compile(r"\s+")


def strip_tags(value: str) -> str:
    return SPACE_RE.sub(" ", html_lib.unescape(TAG_RE.sub(" ", value or ""))).strip()


def to_float(value: Any) -> float | None:
    if value is None:
        return None
    text = str(value).replace(",", "").replace("Rs.", "").replace("LKR", "").strip()
    match = re.search(r"\d+(?:\.\d+)?", text)
    if not match:
        return None
    try:
        return round(float(match.group(0)), 2)
    except ValueError:
        return None


def meta_values(html: str) -> dict[str, str]:
    values = {}
    for name, content in META_RE.findall(html or ""):
        values.setdefault(name.lower(), html_lib.unescape(content or ""))
    return values


def first_image(product: dict[str, Any], meta: dict[str, str]) -> str | None:
    image = product.get("image")
    if isinstance(image, str):
        return image
    if isinstance(image, list) and image:
        first = image[0]
        if isinstance(first, str):
            return first
        if isinstance(first, dict):
            return first.get("url") or first.get("contentUrl")
    if isinstance(image, dict):
        return image.get("url") or image.get("contentUrl")
    return meta.get("og:image") or meta.get("twitter:image")


def _types(value: Any) -> set[str]:
    if isinstance(value, str):
        return {value}
    if isinstance(value, list):
        return {str(item) for item in value}
    return set()


def product_nodes(value: Any) -> Iterable[dict[str, Any]]:
    if isinstance(value, list):
        for item in value:
            yield from product_nodes(item)
        return
    if not isinstance(value, dict):
        return
    if "Product" in _types(value.get("@type")):
        yield value
    for key in ("@graph", "mainEntity", "itemListElement", "hasVariant", "item"):
        if key in value:
            yield from product_nodes(value[key])


def offers_of(product: dict[str, Any]) -> list[dict[str, Any]]:
    offers = product.get("offers")
    if isinstance(offers, dict):
        nested = offers.get("offers")
        if isinstance(nested, list) and nested:
            return [item for item in nested if isinstance(item, dict)]
        return [offers]
    if isinstance(offers, list):
        return [item for item in offers if isinstance(item, dict)]
    return []


def availability_state(value: Any) -> bool | None:
    text = str(value or "").lower()
    if not text:
        return None
    if "outofstock" in text or "soldout" in text or "out of stock" in text:
        return False
    if "instock" in text or "in stock" in text:
        return True
    return None


def visible_stock(html_text: str) -> bool | None:
    lowered = (html_text or "").lower()
    out_index = lowered.find("out of stock")
    sold_index = lowered.find("sold out")
    in_index = lowered.find("in stock")
    candidates = [index for index in (out_index, sold_index, in_index) if index >= 0]
    if not candidates:
        return None
    first = min(candidates)
    if first in (out_index, sold_index):
        return False
    return True


def _json_blocks(html: str) -> list[Any]:
    blocks = []
    for raw in LDJSON_RE.findall(html or ""):
        text = html_lib.unescape(raw.strip())
        try:
            blocks.append(json.loads(text))
        except (ValueError, TypeError):
            continue
    return blocks


def _product_brand(product: dict[str, Any]) -> str | None:
    brand = product.get("brand")
    if isinstance(brand, dict):
        return str(brand.get("name") or "") or None
    if isinstance(brand, str):
        return brand or None
    return None


def _canonical(html: str, fallback: str) -> str:
    match = re.search(
        r'<link[^>]+rel=["\']canonical["\'][^>]+href=["\']([^"\']+)["\']',
        html or "",
        re.I,
    )
    return html_lib.unescape(match.group(1)) if match else fallback


def _slug(url: str) -> str:
    path = urlsplit(url).path.rstrip("/")
    return path.rsplit("/", 1)[-1] if path else ""


def _offer(
    store: StoreConfig,
    *,
    url: str,
    title: str,
    brand_raw: str | None,
    sku: str | None,
    barcode: str | None,
    gtin: str | None,
    variant_text: str | None,
    price: float | None,
    currency: str,
    in_stock: bool | None,
    stock_source: str,
    image_url: str | None,
    source_url: str,
    external_product_id: str | None = None,
    external_variant_id: str | None = None,
    variant_key: str = "",
) -> dict[str, Any]:
    sizes = parse_sizes(title)
    size = primary_size(sizes)
    features = title_features(title, brand_raw)
    product_id = external_product_id or sku or _slug(url)
    return {
        "store_domain": store.domain,
        "external_product_id": str(product_id or _slug(url)),
        "external_variant_id": external_variant_id or "",
        "variant_key": variant_key or "",
        "handle": _slug(source_url),
        "title": title,
        "brand_raw": brand_raw,
        "product_type": None,
        "barcode_raw": barcode,
        "gtin": gtin,
        "manufacturer_code": None,
        "variant_text": variant_text,
        "sku": sku,
        "size_text": size["text"] if size else None,
        "size_value": size["value"] if size else None,
        "size_unit": size["unit"] if size else None,
        "country_edition": features["edition"],
        "source_url": source_url,
        "image_url": image_url,
        "regular_price_text": str(price) if price is not None else None,
        "sale_price_text": None,
        "original_price_text": str(price) if price is not None else None,
        "currency": currency,
        "price_lkr": price if currency == "LKR" else None,
        "compare_at_lkr": None,
        "effective_price_lkr": effective_price(price, None) if currency == "LKR" else None,
        "stock_state": stock_state(in_stock),
        "stock_source": stock_source,
        "extraction_route": store.extraction_route,
    }


def parse_jsonld_page(html: str, url: str, store: StoreConfig) -> tuple[list[dict[str, Any]], bool]:
    """Return (offers, priced). Uses JSON-LD and a stock/price fallback."""
    meta = meta_values(html)
    blocks = _json_blocks(html)
    nodes = []
    for block in blocks:
        nodes.extend(product_nodes(block))
    if not nodes:
        return [], False

    text = strip_tags(html)
    stock_text = visible_stock(text)
    canonical = _canonical(html, url)
    offers: list[dict[str, Any]] = []
    priced = False
    for node in nodes:
        title = clean_text(node.get("name"))
        if not title:
            h1 = H1_RE.search(html)
            title = strip_tags(h1.group(1)) if h1 else ""
        if not title:
            continue
        brand = _product_brand(node)
        image = first_image(node, meta)
        sku = str(node.get("sku") or "").strip() or None
        barcode = None
        gtin = None
        for key in ("gtin", "gtin8", "gtin12", "gtin13", "gtin14"):
            if node.get(key):
                barcode = str(node.get(key)).strip()
                gtin = valid_gtin(barcode)
                break
        node_offers = offers_of(node)
        if not node_offers:
            node_offers = [{}]
        for index, offer in enumerate(node_offers):
            price = to_float(
                offer.get("price")
                or offer.get("lowPrice")
                or offer.get("highPrice")
                or node.get("price")
            )
            currency = str(offer.get("priceCurrency") or node.get("priceCurrency") or "LKR").upper()
            in_stock = availability_state(offer.get("availability") or node.get("availability"))
            stock_source = "jsonld" if in_stock is not None else "page"
            if in_stock is None:
                in_stock = stock_text
            if price is not None and price > 0:
                priced = True
            variant_text = str(offer.get("name") or "").strip() or None
            variant_sku = str(offer.get("sku") or "").strip() or None
            variant_key = variant_sku or (str(index) if len(node_offers) > 1 else "")
            offers.append(
                _offer(
                    store,
                    url=url,
                    title=title,
                    brand_raw=infer_brand_raw(
                        title,
                        brand,
                        store_label=store.display_name,
                        brand_source=store.brand_source,
                    ),
                    sku=variant_sku or sku,
                    barcode=barcode,
                    gtin=gtin,
                    variant_text=variant_text,
                    price=price,
                    currency=currency,
                    in_stock=in_stock,
                    stock_source=stock_source,
                    image_url=image,
                    source_url=canonical,
                    external_product_id=sku,
                    external_variant_id=variant_sku or "",
                    variant_key=variant_key,
                )
            )
    return offers, priced


def parse_visible_page(html: str, url: str, store: StoreConfig) -> tuple[list[dict[str, Any]], bool]:
    """Visible-price fallback used by hibeauty.lk."""
    meta = meta_values(html)
    h1 = H1_RE.search(html or "")
    title = strip_tags(h1.group(1)) if h1 else ""
    if not title:
        title_match = TITLE_RE.search(html or "")
        title = strip_tags(title_match.group(1)) if title_match else ""
    if not title:
        return [], False

    text = strip_tags(html)
    price_matches = [to_float(value) for value in PRICE_RE.findall(text)]
    price = next((value for value in price_matches if value and value > 0), None)
    in_stock = visible_stock(text)
    brand_match = re.search(r"Brand\s*:\s*([^\n|]+?)(?:\s+Code\s*:|\s*$)", text, re.I)
    brand = brand_match.group(1).strip() if brand_match else None
    sku_match = re.search(r"(?:Code|SKU)\s*:\s*#?\s*([A-Za-z0-9._/-]+)", text, re.I)
    sku = sku_match.group(1).strip() if sku_match else None
    canonical = _canonical(html, url)
    offer = _offer(
        store,
        url=url,
        title=title,
        brand_raw=infer_brand_raw(
            title,
            brand,
            store_label=store.display_name,
            brand_source=store.brand_source,
        ),
        sku=sku,
        barcode=None,
        gtin=None,
        variant_text=None,
        price=price,
        currency="LKR",
        in_stock=in_stock,
        stock_source="page",
        image_url=first_image({}, meta),
        source_url=canonical,
        external_product_id=sku,
        variant_key="",
    )
    return [offer], price is not None


def parse_locs(xml_text: str) -> tuple[list[str], bool]:
    """Return (locs, is_index). Namespace-agnostic, with a regex fallback."""
    locs: list[str] = []
    is_index = False
    try:
        root = ET.fromstring(xml_text)
        for element in root.iter():
            tag = element.tag.rsplit("}", 1)[-1].lower()
            if tag == "sitemap":
                is_index = True
            if tag == "loc" and element.text:
                locs.append(element.text.strip())
    except ET.ParseError:
        locs = re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", xml_text, re.I)
        is_index = bool(re.search(r"<sitemap[\s>]", xml_text, re.I))
    return locs, is_index


def collect_sitemap_urls(
    client: PoliteHttp,
    base_url: str,
    *,
    max_sitemaps: int = MAX_SITEMAP_FETCHES,
) -> tuple[list[str], dict[str, Any], list[dict[str, Any]], bool]:
    """Collect all URL-set locs from the store's sitemap(s)."""
    base = base_url.rstrip("/") + "/"
    stats = {"sitemap_fetches": 0, "sitemap_urls_total": 0, "sitemap_notes": []}
    errors: list[dict[str, Any]] = []
    blocked = False
    root_text = None
    root_url = None
    for candidate in SITEMAP_CANDIDATES:
        url = urljoin(base, candidate)
        response = client.fetch(url, cap=40_000_000)
        stats["sitemap_fetches"] += 1
        if response.blocked:
            blocked = True
            errors.append({"class": response.error_class, "message": response.error, "url": url})
            return [], stats, errors, blocked
        if response.ok and "<" in response.text:
            root_text = response.text
            root_url = url
            break
        stats["sitemap_notes"].append(f"{url}: HTTP {response.status or 'error'}")
    if root_text is None:
        errors.append({"class": "sitemap", "message": "no sitemap.xml"})
        return [], stats, errors, blocked

    locs, is_index = parse_locs(root_text)
    if not is_index:
        stats["sitemap_urls_total"] = len(locs)
        return locs, stats, errors, blocked

    collected: list[str] = []
    for sitemap_url in locs[:max_sitemaps]:
        if urlsplit(sitemap_url).netloc.lower() != urlsplit(root_url).netloc.lower():
            continue
        response = client.fetch(sitemap_url, cap=40_000_000)
        stats["sitemap_fetches"] += 1
        if response.blocked:
            blocked = True
            errors.append({"class": response.error_class, "message": response.error, "url": sitemap_url})
            break
        if not response.ok:
            errors.append(
                {"class": response.error_class or "sitemap", "message": response.error, "url": sitemap_url}
            )
            continue
        child_locs, child_index = parse_locs(response.text)
        if child_index:
            for grandchild in child_locs[:max_sitemaps]:
                if urlsplit(grandchild).netloc.lower() != urlsplit(root_url).netloc.lower():
                    continue
                grand_response = client.fetch(grandchild, cap=40_000_000)
                stats["sitemap_fetches"] += 1
                if grand_response.ok:
                    grand_locs, _ = parse_locs(grand_response.text)
                    collected.extend(grand_locs)
                elif grand_response.blocked:
                    blocked = True
                    break
            continue
        collected.extend(child_locs)
    unique = list(dict.fromkeys(collected))
    stats["sitemap_urls_total"] = len(unique)
    return unique, stats, errors, blocked


def _slug_brand_matches(url: str, allowlist: set[str], rules: SitemapRules) -> bool:
    if not allowlist:
        return False
    path = urlsplit(url).path.strip("/")
    segments = [segment for segment in path.split("/") if segment]
    if segments and segments[0].lower() in rules.language_prefixes:
        segments = segments[1:]
    if not segments:
        return False
    slug = segments[-1].lower()
    compact = re.sub(r"[^a-z0-9]+", "", slug)
    for brand in allowlist:
        key = re.sub(r"[^a-z0-9]+", "", str(brand or "").lower())
        if key and (compact.startswith(key) or f"-{key}-" in f"-{slug}-"):
            return True
    return False


def _fetch_urls(
    client: PoliteHttp,
    store: StoreConfig,
    urls: list[str],
    parser: Callable[[str, str, StoreConfig], tuple[list[dict[str, Any]], bool]],
    *,
    stop_requested: Callable[[], bool] | None,
    result: ExtractionResult,
) -> dict[str, Any]:
    """Fetch one list of URLs into ``result``; return transient failures."""
    failed_urls: list[str] = []
    consecutive_failures = 0
    blocked = False
    for url in urls:
        if stop_requested and stop_requested():
            if result.status not in ("blocked", "failed"):
                result.status = "partial"
                result.add_error("stopped", "scan stop requested")
            break
        result.pages_attempted += 1
        response = client.fetch(url, cap=MAX_PAGE_BYTES)
        if response.blocked:
            result.status = "blocked"
            result.http_status = response.status
            result.error_class = response.error_class
            result.add_error(response.error_class or "blocked", response.error or "blocked", url=url)
            blocked = True
            break
        if not response.ok:
            consecutive_failures += 1
            failed_urls.append(url)
            result.add_error(response.error_class or "fetch", response.error or "fetch failed", url=url)
            if consecutive_failures >= 5:
                if result.status not in ("blocked", "failed"):
                    result.status = "partial"
                break
            continue
        consecutive_failures = 0
        result.pages_read += 1
        offers, priced = parser(response.text, response.final_url or url, store)
        if priced:
            result.price_pages += 1
        redirected = bool(response.final_url) and response.final_url != url
        if not offers or redirected:
            # A 200 with no product is still a read URL. Watsans has 172 of
            # these (retired pages). Recording it is what lets a later repair
            # prove it was read. A redirected URL counts too: its product is
            # saved under the new address, so the old one never would.
            result.read_urls.append(url)
        result.offers.extend(offers)
    return {"failed_urls": failed_urls, "blocked": blocked}


def _read_product_urls(
    client: PoliteHttp,
    store: StoreConfig,
    urls: list[str],
    parser: Callable[[str, str, StoreConfig], tuple[list[dict[str, Any]], bool]],
    *,
    scope: str,
    stop_requested: Callable[[], bool] | None = None,
    min_price_rate: float = 95.0,
) -> ExtractionResult:
    result = ExtractionResult(store_domain=store.domain, route=store.extraction_route, scope=scope)
    result.status = ""
    result.expected_records = len(urls)
    if not urls:
        result.status = "failed"
        result.error_class = "product_urls"
        result.add_error("product_urls", "no product-detail URLs to read")
        return result

    if stop_requested and stop_requested():
        result.status = "partial"
        result.add_error("stopped", "scan stop requested")
        return result

    first_pass = _fetch_urls(
        client, store, urls, parser, stop_requested=stop_requested, result=result
    )
    if first_pass["blocked"]:
        return result
    failed_urls = first_pass["failed_urls"]

    # One retry pass for network timeouts and aborted reads, at the same
    # 1-request-per-second spacing. A block is never retried.
    if failed_urls and not (stop_requested and stop_requested()):
        result.retried_pages = len(failed_urls)
        result.notes.append(f"retry pass: {len(failed_urls)} timed-out URLs")
        _fetch_urls(
            client,
            store,
            failed_urls,
            parser,
            stop_requested=stop_requested,
            result=result,
        )

    if result.status not in ("blocked", "failed", "partial"):
        price_rate = (
            result.price_pages * 100.0 / result.pages_read if result.pages_read else 0.0
        )
        # A retried URL counts as read, so completeness is about the URLs that
        # ended up read, not the first-pass count.
        if result.pages_read >= len(urls) and price_rate >= min_price_rate:
            result.status = "complete"
        else:
            result.status = "partial"
    result.records_read = len(result.offers)
    result.price_parse_rate = round(
        result.price_pages * 100.0 / result.pages_read if result.pages_read else 0.0, 2
    )
    return result


def read_tracked_urls(
    client: PoliteHttp,
    store: StoreConfig,
    urls: Iterable[str],
    parser: Callable[[str, str, StoreConfig], tuple[list[dict[str, Any]], bool]],
    *,
    stop_requested: Callable[[], bool] | None = None,
    page_limit: int | None = None,
) -> ExtractionResult:
    selected = list(dict.fromkeys(str(url) for url in urls if url))
    if page_limit is not None:
        selected = selected[: max(0, int(page_limit))]
    return _read_product_urls(
        client,
        store,
        selected,
        parser,
        scope="tracked",
        stop_requested=stop_requested,
    )


def read_custom_pages(
    client: PoliteHttp,
    store: StoreConfig,
    rules: SitemapRules,
    parser: Callable[[str, str, StoreConfig], tuple[list[dict[str, Any]], bool]],
    *,
    scope: str = "full_catalogue",
    brand_allowlist: Iterable[str] | None = None,
    stop_requested: Callable[[], bool] | None = None,
    page_limit: int | None = None,
    min_price_rate: float = 95.0,
) -> ExtractionResult:
    result = ExtractionResult(store_domain=store.domain, route=store.extraction_route, scope=scope)
    result.status = ""
    urls, sitemap_stats, sitemap_errors, blocked = collect_sitemap_urls(client, store.base_url)
    result.errors.extend(sitemap_errors)
    result.notes.extend(sitemap_stats["sitemap_notes"])
    result.notes.append(f"sitemap URLs: {sitemap_stats['sitemap_urls_total']}")
    if blocked:
        result.status = "blocked"
        result.error_class = "blocked"
        return result
    if not urls:
        result.status = "failed"
        result.error_class = "sitemap"
        result.add_error("sitemap", "no sitemap product URLs")
        return result

    kept, removed, total = filter_sitemap_urls(urls, rules)
    result.notes.append(f"sitemap kept: {len(kept)} of {total}; removed: {removed}")
    allow = {str(value) for value in (brand_allowlist or set()) if value}
    if scope == "brand_scoped":
        if not allow:
            result.status = "partial"
            result.error_class = "brand_scope"
            result.add_error("brand_scope", "brand-scoped scan has no brand allowlist")
            return result
        kept = [url for url in kept if _slug_brand_matches(url, allow, rules)]
        result.notes.append(f"brand-scoped URLs: {len(kept)}")
    if page_limit is not None:
        kept = kept[: max(0, int(page_limit))]
    result.expected_records = len(kept)
    if not kept:
        result.status = "failed"
        result.error_class = "product_urls"
        result.add_error("product_urls", "no product-detail URLs after filtering")
        return result

    read = _read_product_urls(
        client,
        store,
        kept,
        parser,
        scope=scope,
        stop_requested=stop_requested,
        min_price_rate=min_price_rate,
    )
    read.notes = result.notes + read.notes
    read.errors = result.errors + read.errors
    read.expected_records = len(kept)
    return read
