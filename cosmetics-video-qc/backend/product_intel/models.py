"""Small value objects shared by Product Intel extraction and matching."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class StoreConfig:
    id: str
    domain: str
    display_name: str
    is_own: bool
    platform: str
    extraction_route: str
    base_url: str
    feed_origin: str | None = None
    brand_source: str = "unknown"
    barcode_source: str = "none"
    stock_source: str = "unknown"
    default_scope: str = "full_catalogue"
    brand_scope_available: bool = False
    background_job: bool = False
    apify_fallback_enabled: bool = False
    # Migration 072: URL path segment(s) of a product page on a custom site (comma
    # separated), and whether the store enters Product Intel calculations.
    custom_product_prefix: str | None = None
    counts_in_analysis: bool = True

    @classmethod
    def from_row(cls, row: dict[str, Any]) -> "StoreConfig":
        return cls(
            id=str(row.get("id") or ""),
            domain=str(row.get("domain") or ""),
            display_name=str(row.get("display_name") or row.get("domain") or ""),
            is_own=bool(row.get("is_own")),
            platform=str(row.get("platform") or ""),
            extraction_route=str(row.get("extraction_route") or ""),
            base_url=str(row.get("base_url") or ""),
            feed_origin=row.get("feed_origin"),
            brand_source=str(row.get("brand_source") or "unknown"),
            barcode_source=str(row.get("barcode_source") or "none"),
            stock_source=str(row.get("stock_source") or "unknown"),
            default_scope=str(row.get("default_scope") or "full_catalogue"),
            brand_scope_available=bool(row.get("brand_scope_available")),
            background_job=bool(row.get("background_job")),
            apify_fallback_enabled=bool(row.get("apify_fallback_enabled")),
            custom_product_prefix=(str(row.get("custom_product_prefix") or "").strip() or None),
            counts_in_analysis=row.get("counts_in_analysis") is not False,
        )


@dataclass
class ExtractionResult:
    """One store's observed result for one scan."""

    store_domain: str
    route: str
    status: str = "failed"
    scope: str = "full_catalogue"
    pages_attempted: int = 0
    pages_read: int = 0
    records_read: int = 0
    expected_records: int | None = None
    price_parse_rate: float | None = None
    duration_sec: int = 0
    request_count: int = 0
    cost_usd: float = 0.0
    http_status: int | None = None
    error_class: str | None = None
    errors: list[dict[str, Any]] = field(default_factory=list)
    offers: list[dict[str, Any]] = field(default_factory=list)
    own_products: list[dict[str, Any]] = field(default_factory=list)
    brand_listings: list[dict[str, Any]] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    timings: dict[str, float] = field(default_factory=dict)
    price_pages: int = 0
    retried_pages: int = 0
    # URLs that were fetched successfully but yielded no product (retired or
    # non-product pages). Needed so a repair can prove the URL was read.
    read_urls: list[str] = field(default_factory=list)
    # The last 429 this store answered, with its own Retry-After and timing.
    # Always the raw fact; the worker turns it into details.retry_at.
    rate_limit: dict[str, Any] | None = None
    # How this store's pages were retrieved: per-page method, credits reserved,
    # budget remaining, page cap and any fallback failure. Empty on every scan
    # that made no Bright Data request.
    retrieval: dict[str, Any] = field(default_factory=dict)
    # Feed-only hooks used after reading, never persisted: put the cursor back on
    # the first page whose rows were not written, or say where that page is.
    checkpoint_rollback: Any = None
    checkpoint_resume_from: int | None = None

    # The cursor hooks are callables/metadata for one in-process run; anything
    # that serializes the result must not try to encode them.
    _NON_SERIALIZED = ("checkpoint_rollback", "checkpoint_resume_from")

    def as_dict(self) -> dict[str, Any]:
        data = {
            name: getattr(self, name) for name in self.__dataclass_fields__
        }
        for name in self._NON_SERIALIZED:
            data.pop(name, None)
        return data

    @property
    def complete(self) -> bool:
        return self.status == "complete"

    @property
    def is_full_catalogue_complete(self) -> bool:
        return self.status == "complete" and self.scope == "full_catalogue"

    def add_error(self, error_class: str, message: str, *, url: str | None = None):
        item = {"class": error_class, "message": str(message)[:300]}
        if url:
            item["url"] = url
        self.errors.append(item)
