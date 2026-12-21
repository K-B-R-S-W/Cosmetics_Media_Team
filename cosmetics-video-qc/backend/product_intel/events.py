"""Change-log rules (spec section 7.4). Pure functions."""

from __future__ import annotations

from typing import Any, Iterable

from product_intel import offer_status
from product_intel.models import ExtractionResult

PRICE_EVENTS = ("price_increase", "price_decrease")
STOCK_EVENTS = ("sold_out", "back_in_stock")


def offer_key(row: dict[str, Any]) -> tuple[str, str, str]:
    return (
        str(row.get("store_id") or ""),
        str(row.get("external_product_id") or ""),
        str(row.get("variant_key") or ""),
    )


def _number(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _sale_active(row: dict[str, Any]) -> bool:
    compare = _number(row.get("compare_at_lkr"))
    effective = _number(row.get("effective_price_lkr"))
    return compare is not None and effective is not None and compare > effective


def _value(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "price": _number(row.get("effective_price_lkr")),
        "compare_at": _number(row.get("compare_at_lkr")),
        "stock": row.get("stock_state"),
        "sale": _sale_active(row),
        "currency": row.get("currency"),
    }


def _event(
    *,
    store_id: str,
    offer_id: str,
    event_type: str,
    previous: dict[str, Any] | None,
    current: dict[str, Any] | None,
    scan_id: str,
    observed_at: str,
) -> dict[str, Any]:
    previous_price = _number((previous or {}).get("price"))
    current_price = _number((current or {}).get("price"))
    change_lkr = None
    change_pct = None
    if previous_price is not None and current_price is not None:
        change_lkr = round(current_price - previous_price, 2)
        if previous_price:
            change_pct = round((current_price - previous_price) * 100.0 / previous_price, 3)
    return {
        "store_id": store_id,
        "entity_type": "offer",
        "offer_id": offer_id,
        "event_type": event_type,
        "previous_value": previous,
        "current_value": current,
        "change_pct": change_pct,
        "change_lkr": change_lkr,
        "scan_id": scan_id,
        "observed_at": observed_at,
    }


def _status_events(previous: dict[str, Any], current: dict[str, Any]) -> list[str]:
    """New statuses this read established, compared with the last read.

    A row whose ``preorder`` is NULL was never read with status detection, so
    nothing about it can be called new: without this the first scan would report
    every existing pre-order and low-stock listing as a change.
    """
    found: list[str] = []
    if previous.get("preorder") is False and current.get("preorder") is True:
        found.append("preorder_started")
    if (
        previous.get("preorder") is not None
        and offer_status.is_low(current)
        and not offer_status.is_low(previous)
    ):
        found.append("low_stock")
    if not current.get("preorder") and offer_status.crossed_long_out(previous, current):
        found.append("out_30_days")
    return found


def build_change_events(
    previous_offers: Iterable[dict[str, Any]],
    new_db_offers: Iterable[dict[str, Any]],
    *,
    store_id: str,
    scan_id: str,
    result: ExtractionResult,
    baseline_exists: bool,
    observed_at: str,
    status_offer_ids: Iterable[str] = (),
) -> dict[str, Any]:
    """Return ``{"events": [...], "missing_updates": [...]}``.

    Status events (pre-order, low stock, out or gone 30+ days) are raised only for
    ``status_offer_ids``, the listings matched to our products: every listing's
    30 days are up on the same scan, thousands at once. Each listing still carries
    its status whether or not an event is raised.

    The rules avoid removal events outside Complete Full-catalogue scans, stock
    events across Unknown, and events caused by a read-method change.
    """
    status_ids = {str(value) for value in status_offer_ids}
    previous = {offer_key(row): row for row in previous_offers if row.get("id")}
    new_rows = {offer_key(row): row for row in new_db_offers if row.get("id")}
    status = str(result.status or "")
    scope = str(result.scope or "")
    complete_full = status == "complete" and scope == "full_catalogue"
    # A blocked run is a witness too. It read those pages and wrote the values it
    # saw, so the change it observed exists only here: by the time a later run
    # completes, the stored row already holds the new value and the comparison
    # finds nothing. Without this, a price cut or a sell-out seen in a blocked
    # run is silently lost. Absence is unaffected: `complete_full` still gates
    # missing/removed, because only a finished catalogue can say a product is gone.
    can_price = status in ("complete", "partial", "blocked")
    # An arrival is a positive observation: "this row was not stored and is now".
    # A blocked run with a real baseline is as good a witness as a complete one,
    # and it is the ONLY witness when the row arrived on a page read before the
    # block. Absence below stays gated on `complete_full`.
    can_report_new = complete_full or (status == "blocked" and baseline_exists)
    route_changed = any(
        row.get("extraction_route")
        and str(row.get("extraction_route")) != str(result.route)
        for row in previous.values()
    )
    events: list[dict[str, Any]] = []
    missing_updates: list[dict[str, Any]] = []

    for key, row in new_rows.items():
        previous_row = previous.get(key)
        if previous_row is None:
            if can_report_new and baseline_exists:
                events.append(
                    _event(
                        store_id=store_id,
                        offer_id=str(row["id"]),
                        event_type="new_product",
                        previous=None,
                        current=_value(row),
                        scan_id=scan_id,
                        observed_at=observed_at,
                    )
                )
            continue
        if route_changed or not can_price:
            continue
        old_value = _value(previous_row)
        new_value = _value(row)
        old_price = old_value["price"]
        new_price = new_value["price"]
        if old_price is not None and new_price is not None and old_price != new_price:
            events.append(
                _event(
                    store_id=store_id,
                    offer_id=str(row["id"]),
                    event_type="price_increase" if new_price > old_price else "price_decrease",
                    previous=old_value,
                    current=new_value,
                    scan_id=scan_id,
                    observed_at=observed_at,
                )
            )
        if old_value["sale"] != new_value["sale"]:
            events.append(
                _event(
                    store_id=store_id,
                    offer_id=str(row["id"]),
                    event_type="discount_started" if new_value["sale"] else "discount_ended",
                    previous=old_value,
                    current=new_value,
                    scan_id=scan_id,
                    observed_at=observed_at,
                )
            )
        for status_event in _status_events(previous_row, row) if str(row["id"]) in status_ids else []:
            events.append(
                _event(
                    store_id=store_id,
                    offer_id=str(row["id"]),
                    event_type=status_event,
                    previous=old_value,
                    current={**new_value, "low_stock_left": row.get("low_stock_left")},
                    scan_id=scan_id,
                    observed_at=observed_at,
                )
            )
        old_stock = str(previous_row.get("stock_state") or "")
        new_stock = str(row.get("stock_state") or "")
        if old_stock != new_stock and "unknown" not in (old_stock, new_stock):
            if old_stock == "in_stock" and new_stock == "out_of_stock":
                event_type = "sold_out"
            elif old_stock == "out_of_stock" and new_stock == "in_stock":
                event_type = "back_in_stock"
            else:
                event_type = None
            if event_type:
                events.append(
                    _event(
                        store_id=store_id,
                        offer_id=str(row["id"]),
                        event_type=event_type,
                        previous=old_value,
                        current=new_value,
                        scan_id=scan_id,
                        observed_at=observed_at,
                    )
                )

    # A URL that was fetched and returned no product (a retired page) is not
    # evidence that a known product disappeared: the page itself is gone. Such
    # a URL must never move a stored offer toward a removal event.
    read_without_product = {
        str(url or "") for url in (getattr(result, "read_urls", None) or [])
    }

    if complete_full and not route_changed:
        for key, row in previous.items():
            if key in new_rows:
                continue
            if str(row.get("source_url") or "") in read_without_product:
                continue
            missing = int(row.get("missing_full_scans") or 0) + 1
            first_missing = row.get("first_missing_scan_id") or scan_id
            # The first removal time is the fact; a later scan that still misses
            # the listing must not move it.
            removed_at = (row.get("removed_at") or observed_at) if missing >= 2 else None
            update = {
                "offer_id": str(row["id"]),
                "missing_full_scans": missing,
                "first_missing_scan_id": first_missing,
                "removed_at": removed_at,
            }
            age = offer_status.days_between(removed_at, observed_at)
            if not row.get("gone_confirmed_at") and age is not None and age >= offer_status.LONG_OUT_DAYS:
                update["gone_confirmed_at"] = observed_at
            if "gone_confirmed_at" in update and str(row["id"]) in status_ids:
                gone = _event(
                    store_id=store_id,
                    offer_id=str(row["id"]),
                    event_type="gone_30_days",
                    previous=_value(row),
                    current=None,
                    scan_id=scan_id,
                    observed_at=observed_at,
                )
                gone["current_value"] = {"removed_at": removed_at}
                events.append(gone)
            missing_updates.append(update)
            if missing == 2:
                event = _event(
                    store_id=store_id,
                    offer_id=str(row["id"]),
                    event_type="removed_product",
                    previous=_value(row),
                    current=None,
                    scan_id=scan_id,
                    observed_at=observed_at,
                )
                event["current_value"] = {"first_missing_scan_id": first_missing}
                events.append(event)

    return {"events": events, "missing_updates": missing_updates}
