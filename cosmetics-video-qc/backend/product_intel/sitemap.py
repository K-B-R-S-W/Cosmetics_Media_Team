"""Sitemap URL classification for the three custom stores.

Only real product-detail URLs are kept. Blog, category, brand-listing, search,
cart, static and duplicate URLs are removed with a recorded reason.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable
from urllib.parse import parse_qsl, urlsplit, urlunsplit

ASSET_EXTENSIONS = {
    ".jpg",
    ".jpeg",
    ".png",
    ".gif",
    ".webp",
    ".svg",
    ".css",
    ".js",
    ".pdf",
    ".xml",
    ".json",
    ".zip",
    ".woff",
    ".woff2",
    ".ttf",
}

NON_PRODUCT_PREFIXES = {
    "about",
    "account",
    "assets",
    "author",
    "blog",
    "blogs",
    "brand",
    "brands",
    "cart",
    "category",
    "categories",
    "checkout",
    "collection",
    "collections",
    "contact",
    "feed",
    "login",
    "media",
    "page",
    "pages",
    "privacy-policy",
    "product-list",
    "search",
    "shop",
    "sitemap",
    "static",
    "tag",
    "tags",
    "terms-condition",
    "terms-conditions",
    "wishlist",
}

TRACKING_QUERY_PREFIXES = ("utm_", "fbclid", "gclid", "mc_cid", "mc_eid", "ref")


@dataclass(frozen=True)
class SitemapRules:
    domain: str
    product_prefixes: tuple[str, ...]
    language_prefixes: tuple[str, ...] = ("en", "si", "ta")

    @property
    def host(self) -> str:
        return self.domain.lower().lstrip(".")


STORE_RULES = {
    "beautyharbour.lk": SitemapRules("beautyharbour.lk", ("product",)),
    "hibeauty.lk": SitemapRules("hibeauty.lk", ("products",)),
    "watsans.lk": SitemapRules("watsans.lk", ("product-details",)),
}


def rules_for(domain: str) -> SitemapRules | None:
    return STORE_RULES.get(str(domain or "").lower())


def rules_for_store(store) -> SitemapRules | None:
    """Sitemap rules for a store: the registered ones first, then the store row's prefix.

    A custom store added from Settings carries its product URL prefix(es) in
    ``custom_product_prefix`` (comma separated). The three original stores keep their
    registered rules, so their behaviour is unchanged. None = the prefix is not known yet.
    """
    registered = rules_for(getattr(store, "domain", ""))
    if registered is not None:
        return registered
    raw = str(getattr(store, "custom_product_prefix", "") or "")
    prefixes = tuple(
        part.strip().strip("/").lower() for part in raw.replace(";", ",").split(",") if part.strip().strip("/")
    )
    if not prefixes:
        return None
    return SitemapRules(str(getattr(store, "domain", "")).lower(), prefixes)


def _host_matches(host: str, domain: str) -> bool:
    host = host.lower().lstrip(".")
    return host == domain or host == f"www.{domain}"


def _normalise_query(query: str) -> str:
    pairs = []
    for key, value in parse_qsl(query, keep_blank_values=True):
        lower = key.lower()
        if any(lower == prefix or lower.startswith(prefix) for prefix in TRACKING_QUERY_PREFIXES):
            continue
        pairs.append((key, value))
    return "&".join(f"{key}={value}" for key, value in sorted(pairs))


def normalise_sitemap_url(url: str) -> str | None:
    parts = urlsplit(str(url or "").strip())
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return None
    host = parts.netloc.lower()
    if host.startswith("www."):
        host = host[4:]
    path = parts.path or "/"
    return urlunsplit((parts.scheme.lower(), host, path, _normalise_query(parts.query), ""))


def classify_sitemap_url(url: str, rules: SitemapRules) -> tuple[bool, str | None, str | None]:
    """Return (keep, reason, normalised_url)."""
    normalised = normalise_sitemap_url(url)
    if normalised is None:
        return False, "invalid_url", None
    parts = urlsplit(normalised)
    if not _host_matches(parts.netloc, rules.host):
        return False, "other_host", normalised

    path = parts.path.strip("/")
    if not path:
        return False, "non_product_path:root", normalised
    segments = [segment for segment in path.split("/") if segment]
    if segments and segments[0].lower() in rules.language_prefixes:
        segments = segments[1:]
    if not segments:
        return False, "non_product_path:root", normalised

    first = segments[0].lower()
    suffix = "." + first.rsplit(".", 1)[-1] if "." in first else ""
    if suffix in ASSET_EXTENSIONS or path.lower().endswith(tuple(ASSET_EXTENSIONS)):
        return False, "asset", normalised

    if first in rules.product_prefixes:
        if len(segments) < 2 or not segments[1]:
            return False, "invalid_product_url", normalised
        return True, None, normalised

    reason = f"non_product_path:{first}"
    if first not in NON_PRODUCT_PREFIXES:
        reason = f"non_product_path:{first}"
    return False, reason, normalised


def filter_sitemap_urls(
    urls: Iterable[str],
    rules: SitemapRules,
) -> tuple[list[str], dict[str, int], int]:
    """Return (kept, removed-by-reason, total)."""
    kept: list[str] = []
    removed: dict[str, int] = {}
    seen: set[str] = set()
    total = 0
    for url in urls:
        total += 1
        keep, reason, normalised = classify_sitemap_url(url, rules)
        if normalised and normalised in seen:
            removed["duplicate"] = removed.get("duplicate", 0) + 1
            continue
        if normalised:
            seen.add(normalised)
        if keep:
            kept.append(normalised)
        else:
            key = reason or "invalid_url"
            removed[key] = removed.get(key, 0) + 1
    return kept, removed, total


def report_sitemap_filter(urls: Iterable[str], rules: SitemapRules) -> dict:
    kept, removed, total = filter_sitemap_urls(urls, rules)
    return {
        "domain": rules.domain,
        "total": total,
        "kept": len(kept),
        "removed": total - len(kept),
        "removed_reasons": dict(sorted(removed.items())),
        "kept_examples": kept[:5],
    }
