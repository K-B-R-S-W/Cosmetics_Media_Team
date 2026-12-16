"""Detect how a competitor's web store can be read (Shopify, WooCommerce or custom).

Used when a competitor with a website is added in Settings, so Product Intel can scan
it without anyone writing a scraper. Polite and read-only: at most a handful of GETs,
through ``PoliteHttp`` (robots.txt, pacing, host cooldowns). Nothing is stored here;
the caller (``store_sync``) writes the result.

  1. Shopify      GET /products.json?limit=1               -> JSON with a "products" list
  2. WooCommerce  GET /wp-json/wc/store/v1/products?per_page=1 -> JSON list
  3. custom       the sitemap, and the product URL prefix most of its pages share

A site that cannot be read (blocked, no sitemap, no recognisable product URLs) gets
``status = "needs_setup"``: it is registered but disabled, with a plain-language reason,
instead of failing silently or guessing.
"""

from __future__ import annotations

import json
import re
from collections import Counter
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit

from product_intel.extract.custom.base import collect_sitemap_urls
from product_intel.polite_http import PoliteHttp
from product_intel.sitemap import ASSET_EXTENSIONS, NON_PRODUCT_PREFIXES

STATUS_OK = "ok"
STATUS_NEEDS_SETUP = "needs_setup"

ROUTE_SHOPIFY = "shopify_feed"
ROUTE_WOO = "woo_store_api"
ROUTE_CUSTOM = "custom_generic"

LANGUAGE_PREFIXES = {"en", "si", "ta"}
# Never a product path: theme/upload folders (an image sitemap is full of them) and a
# front controller, under which product and category pages share the same shape.
NEVER_PRODUCT_PREFIXES = {
    "wp-content", "wp-includes", "wp-json", "cdn-cgi", "uploads", "index.php",
    "product-category", "product-tag", "product-brand", "product_cat", "product_tag", "product_brand",
}
# Usually a listing page, but some WooCommerce sites publish every product under it.
# Used only when no other prefix qualifies.
FALLBACK_PREFIX = "shop"
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".avif"}
MIN_PREFIX_URLS = 3
# A prefix has to account for at least this share of the candidate product URLs.
MIN_PREFIX_SHARE = 0.5


@dataclass
class Detection:
    domain: str
    status: str = STATUS_NEEDS_SETUP
    platform: str = "custom"
    extraction_route: str = ROUTE_CUSTOM
    base_url: str = ""
    feed_origin: str | None = None
    brand_source: str = "title_derived"
    barcode_source: str = "none"
    stock_source: str = "page"
    default_scope: str = "full_catalogue"
    custom_product_prefix: str | None = None
    notes: str = ""
    evidence: list[str] = field(default_factory=list)

    def as_store_fields(self) -> dict[str, Any]:
        """The ``product_intel_stores`` columns this detection decides."""
        return {
            "platform": self.platform,
            "extraction_route": self.extraction_route,
            "base_url": self.base_url,
            "feed_origin": self.feed_origin,
            "brand_source": self.brand_source,
            "barcode_source": self.barcode_source,
            "stock_source": self.stock_source,
            "default_scope": self.default_scope,
            "custom_product_prefix": self.custom_product_prefix,
        }


def _stem(value: str) -> str:
    """A comparison key: the host without www/TLD, letters and digits only."""
    host = str(value or "").lower().strip()
    host = re.sub(r"^https?://", "", host).split("/")[0]
    host = re.sub(r"^www\.", "", host)
    host = host.rsplit(".", 1)[0] if "." in host else host
    return re.sub(r"[^a-z0-9]", "", host)


def _json(text: str) -> Any:
    try:
        return json.loads(text)
    except (TypeError, ValueError):
        return None


def _try_shopify(client: PoliteHttp, base: str, domain: str, detection: Detection) -> bool:
    response = client.fetch(f"{base}/products.json?limit=1")
    detection.evidence.append(f"products.json: {response.status or response.error_class or 'error'}")
    if response.blocked:
        return False
    document = _json(response.text) if response.ok else None
    if not isinstance(document, dict) or not isinstance(document.get("products"), list):
        return False
    detection.platform = "shopify"
    detection.extraction_route = ROUTE_SHOPIFY
    detection.base_url = base
    detection.feed_origin = base
    detection.stock_source = "feed"
    products = document["products"]
    vendor = str((products[0] or {}).get("vendor") or "") if products else ""
    # A vendor field that just repeats the store name says nothing about the brand.
    detection.brand_source = "title_derived" if (not vendor or _stem(vendor) == _stem(domain)) else "vendor"
    variants = (products[0] or {}).get("variants") if products else None
    has_barcode = any(str((v or {}).get("barcode") or "").strip() for v in (variants or []))
    detection.barcode_source = "feed" if has_barcode else "none"
    detection.status = STATUS_OK
    detection.notes = "Shopify store detected from /products.json."
    return True


def _try_woocommerce(client: PoliteHttp, base: str, detection: Detection) -> bool:
    response = client.fetch(f"{base}/wp-json/wc/store/v1/products?per_page=1")
    detection.evidence.append(f"wc store api: {response.status or response.error_class or 'error'}")
    if response.blocked:
        return False
    document = _json(response.text) if response.ok else None
    if not isinstance(document, list):
        return False
    detection.platform = "woocommerce"
    detection.extraction_route = ROUTE_WOO
    detection.base_url = base
    detection.feed_origin = None
    detection.stock_source = "feed"
    first = document[0] if document and isinstance(document[0], dict) else {}
    detection.brand_source = "brand_taxonomy" if first.get("brands") else "title_derived"
    detection.barcode_source = "none"
    detection.status = STATUS_OK
    detection.notes = "WooCommerce store detected from its Store API."
    return True


def guess_product_prefix(urls: list[str], domain: str) -> tuple[str | None, int, int]:
    """(prefix, urls using it, candidate urls). The path segment most product pages share."""
    host = domain.lower().lstrip(".")
    counts: Counter[str] = Counter()
    candidates = 0
    fallback = 0
    for url in urls:
        parts = urlsplit(str(url or "").strip())
        netloc = parts.netloc.lower()
        if netloc.startswith("www."):
            netloc = netloc[4:]
        if netloc != host:
            continue
        segments = [segment for segment in parts.path.split("/") if segment]
        if segments and segments[0].lower() in LANGUAGE_PREFIXES:
            segments = segments[1:]
        if len(segments) < 2:
            continue
        first = segments[0].lower()
        if first in NEVER_PRODUCT_PREFIXES or parts.path.lower().endswith(tuple(ASSET_EXTENSIONS | IMAGE_EXTENSIONS)):
            continue
        if first == FALLBACK_PREFIX:
            fallback += 1
            continue
        if first in NON_PRODUCT_PREFIXES or ("." in first and "." + first.rsplit(".", 1)[-1] in ASSET_EXTENSIONS):
            continue
        candidates += 1
        counts[first] += 1
    best = counts.most_common(1)[0][1] if counts else 0
    if fallback >= MIN_PREFIX_URLS and best < MIN_PREFIX_URLS and fallback >= (candidates + fallback) * MIN_PREFIX_SHARE:
        return FALLBACK_PREFIX, fallback, candidates + fallback
    if not counts:
        return None, 0, candidates
    prefix, used = counts.most_common(1)[0]
    if used < MIN_PREFIX_URLS or used < candidates * MIN_PREFIX_SHARE:
        return None, used, candidates
    return prefix, used, candidates


def _try_custom(client: PoliteHttp, base: str, domain: str, detection: Detection) -> None:
    urls, stats, errors, blocked = collect_sitemap_urls(client, base)
    total = stats.get("sitemap_urls_total", len(urls))
    detection.evidence.append(f"sitemap: {total} urls")
    detection.platform = "custom"
    detection.extraction_route = ROUTE_CUSTOM
    detection.base_url = base
    detection.feed_origin = None
    if blocked:
        detection.notes = "Needs setup: the site blocked our request (rate limited or refused). Try again later or add it by hand."
        return
    if not urls:
        reason = str((errors or [{}])[0].get("message") or "no sitemap.xml")
        detection.notes = f"Needs setup: not Shopify or WooCommerce, and no readable sitemap ({reason})."
        return
    prefix, used, candidates = guess_product_prefix(urls, domain)
    if not prefix:
        detection.notes = (
            "Needs setup: not Shopify or WooCommerce, and no single product URL pattern was found "
            f"in {total} sitemap URLs. Set the product URL prefix on the store."
        )
        return
    detection.custom_product_prefix = prefix
    detection.stock_source = "page"
    detection.brand_source = "title_derived"
    detection.status = STATUS_OK
    detection.notes = f"Custom site: product pages use /{prefix}/ ({used} of {candidates} candidate sitemap URLs)."


def detect_store(client: PoliteHttp, domain: str) -> Detection:
    """Work out the platform of ``domain``. Never raises: a failure is a "needs_setup" result."""
    clean = str(domain or "").strip().lower()
    detection = Detection(domain=clean)
    if not clean:
        detection.notes = "Needs setup: the competitor has no website domain."
        return detection
    bases = [f"https://{clean}"]
    if not clean.startswith("www."):
        bases.append(f"https://www.{clean}")
    try:
        for base in bases:
            probe = Detection(domain=clean)
            if _try_shopify(client, base, clean, probe) or _try_woocommerce(client, base, probe):
                probe.evidence = detection.evidence + probe.evidence
                return probe
            detection.evidence.extend(probe.evidence)
        _try_custom(client, bases[0], clean, detection)
    except Exception as exc:  # noqa: BLE001 - detection must never break the Settings save
        detection.status = STATUS_NEEDS_SETUP
        detection.notes = f"Needs setup: detection failed ({type(exc).__name__})."
    return detection
