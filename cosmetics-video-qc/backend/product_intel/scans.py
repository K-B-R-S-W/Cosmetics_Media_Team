"""Scan scope and status rules (spec section 4.1).

Pure functions: no network and no database. Extraction supplies the counters;
this module decides the one allowed status.
"""

from __future__ import annotations

from typing import Iterable

SCOPE_FULL = "full_catalogue"
SCOPE_BRAND = "brand_scoped"
SCOPE_TRACKED = "tracked"

STATUS_COMPLETE = "complete"
STATUS_PARTIAL = "partial"
STATUS_BLOCKED = "blocked"
STATUS_FAILED = "failed"
STATUS_NOT_CHECKED = "not_checked"

SCOPES = (SCOPE_FULL, SCOPE_BRAND, SCOPE_TRACKED)
STORE_STATUSES = (
    STATUS_COMPLETE,
    STATUS_PARTIAL,
    STATUS_BLOCKED,
    STATUS_FAILED,
    STATUS_NOT_CHECKED,
)
ACTIVE_STATUSES = ("queued", "running")
TERMINAL_STATUSES = STORE_STATUSES


def normalise_scope(value: str | None) -> str:
    scope = str(value or "").strip().lower()
    return scope if scope in SCOPES else SCOPE_FULL


def is_full_catalogue(scope: str | None) -> bool:
    return normalise_scope(scope) == SCOPE_FULL


def counts_as_successful_full_scan(status: str | None, scope: str | None) -> bool:
    return str(status or "").lower() == STATUS_COMPLETE and is_full_catalogue(scope)


def compute_store_status(
    route: str,
    *,
    blocked: bool = False,
    fetch_failed: bool = False,
    stopped: bool = False,
    ended: bool = True,
    pages_attempted: int = 0,
    pages_read: int = 0,
    records_read: int = 0,
    expected_records: int | None = None,
    price_parse_rate: float | None = None,
    variation_errors: int = 0,
    min_price_rate: float = 95.0,
) -> str:
    """Return the single spec status for one store's scan."""
    if blocked:
        return STATUS_BLOCKED
    if stopped:
        return STATUS_PARTIAL
    if fetch_failed and pages_read == 0:
        return STATUS_FAILED
    if pages_read == 0 and pages_attempted > 0:
        return STATUS_FAILED

    route_key = str(route or "").lower()
    if route_key.startswith("woo"):
        if (
            ended
            and expected_records is not None
            and records_read == expected_records
            and variation_errors == 0
        ):
            return STATUS_COMPLETE
        return STATUS_PARTIAL

    if route_key.startswith("shopify"):
        return STATUS_COMPLETE if ended and not fetch_failed else STATUS_PARTIAL

    if route_key.startswith("custom"):
        if (
            ended
            and expected_records is not None
            and pages_attempted == expected_records
            and price_parse_rate is not None
            and float(price_parse_rate) >= float(min_price_rate)
        ):
            return STATUS_COMPLETE
        return STATUS_PARTIAL

    if ended and not fetch_failed:
        return STATUS_COMPLETE
    return STATUS_PARTIAL


def derive_scan_status(store_statuses: Iterable[str], *, stop_requested: bool = False) -> str:
    """Parent scan status from terminal per-store statuses."""
    statuses = [str(value or "").lower() for value in store_statuses]
    if not statuses:
        return STATUS_FAILED
    if any(status in ACTIVE_STATUSES for status in statuses):
        return "running"
    if all(status == STATUS_COMPLETE for status in statuses):
        return STATUS_COMPLETE
    if all(status in (STATUS_FAILED, STATUS_BLOCKED) for status in statuses):
        return STATUS_FAILED
    if stop_requested:
        return "stopped"
    return STATUS_PARTIAL


def status_is_complete(value: str | None) -> bool:
    return str(value or "").lower() == STATUS_COMPLETE


def status_is_terminal(value: str | None) -> bool:
    return str(value or "").lower() in TERMINAL_STATUSES
