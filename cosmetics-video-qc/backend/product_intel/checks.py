""""Check price": refresh our price and the saved matches for ONE of our products.

This is not a scan. It reads only the saved links of one product and writes only
price, stock and observed time. It never marks anything missing or removed,
never touches scan coverage, scan status or feed cursors, and never writes a
match or a review decision.

Stores are read in parallel, one thread per store, each with its own polite
client, so every host keeps its own spacing and 429 window. All price writes
happen on the calling thread, one store at a time, as each read finishes.
"""

from __future__ import annotations

import logging
import os
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from typing import Any, Callable
from urllib.parse import urlsplit

from product_intel import check_reads, events, offer_status
from product_intel import repository as repo
from product_intel.flags import suspect_flags
from product_intel.host_cooldowns import DbHostCooldownStore
from product_intel.models import ExtractionResult, StoreConfig
from product_intel.polite_http import PoliteHttp

logger = logging.getLogger(__name__)

# The most a person is made to wait on one store's Retry-After. Longer than that
# and the store is reported "Blocked, try later". 60 s is the longest Shopify has
# asked for here, plus up to 3 s of jitter.
RATE_LIMIT_WAIT_SEC = 75.0
REQUEST_TIMEOUT_SEC = 20.0
# No new request starts after this; unread listings keep their saved price.
CHECK_DEADLINE_SEC = 420.0
STALE_AFTER_SEC = 600
# Shopify .js carries no currency code, so a price far from the saved one is
# treated as the wrong currency view and not written.
CURRENCY_RATIO = (0.5, 2.0)

QUEUED = "queued"
NOT_MATCHED = "not_matched"
UNVERIFIED = "unverified_currency"
SHOWN_MATCH_STATES = ["accepted", "pending"]

PRODUCT_COLUMNS = "id,store_id,external_product_id,handle,title,brand_key,source_url"
VARIANT_COLUMNS = (
    "id,own_product_id,external_variant_id,title,brand_key,sku,gtin,size_text,"
    "size_value,size_unit,price_lkr,compare_at_lkr,effective_price_lkr,stock_state,"
    "source_url,observed_at"
)
MATCH_COLUMNS = "id,own_variant_id,store_id,offer_id,state,confidence"
OFFER_COLUMNS = (
    "id,store_id,external_product_id,external_variant_id,variant_key,handle,title,"
    "brand_key,variant_text,size_value,size_unit,source_url,stock_state,currency,"
    "price_lkr,compare_at_lkr,effective_price_lkr,extraction_route,observed_at,"
    "out_of_stock_since,preorder,low_stock_left"
)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _number(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _handle(offer: dict) -> str:
    path = urlsplit(str(offer.get("source_url") or "")).path
    if "/products/" in path:
        return path.split("/products/", 1)[1].strip("/")
    return str(offer.get("handle") or "")


def _read_key(store: StoreConfig, row: dict, *, own_handle: str | None = None) -> str:
    """What one request is for: variants sharing a product page are read once."""
    if store.extraction_route.startswith("shopify_feed"):
        return own_handle if own_handle is not None else _handle(row)
    if store.extraction_route.startswith("woo"):
        return str(row.get("variant_key") or row.get("external_product_id") or "")
    return str(row.get("source_url") or "")


# ------------------------------------------------------------------ planning ----


def plan_stores(check: dict, *, db: Any) -> tuple[list[dict], dict, dict, dict]:
    """(store entries, stores by id, previous rows by listing key, product)."""
    products = repo.select_all(
        repo.OWN_PRODUCTS,
        select=PRODUCT_COLUMNS,
        filters=(("id", [str(check["own_product_id"])]),),
        db=db,
    )
    if not products:
        raise ValueError("product not found")
    product = products[0]
    variants = repo.select_all(
        repo.OWN_VARIANTS,
        select=VARIANT_COLUMNS,
        filters=(("own_product_id", [product["id"]]),),
        db=db,
    )
    by_variant = {str(row["id"]): row for row in variants}
    matches = (
        repo.select_all(
            repo.MATCHES,
            select=MATCH_COLUMNS,
            filters=(
                ("own_variant_id", list(by_variant)),
                ("state", SHOWN_MATCH_STATES),
            ),
            db=db,
        )
        if by_variant
        else []
    )
    offer_ids = sorted({str(match["offer_id"]) for match in matches})
    offers = (
        repo.select_all(
            repo.OFFERS, select=OFFER_COLUMNS, filters=(("id", offer_ids),), db=db
        )
        if offer_ids
        else []
    )
    by_offer = {str(row["id"]): row for row in offers}
    stores = {str(row["id"]): StoreConfig.from_row(row) for row in repo.list_stores(db=db)}

    entries: dict[str, dict] = {}
    previous: dict[str, dict] = {}

    def entry(store: StoreConfig) -> dict:
        return entries.setdefault(
            store.id,
            {
                "store_id": store.id,
                "domain": store.domain,
                "name": store.display_name,
                "is_own": store.is_own,
                "status": QUEUED,
                "listings": [],
            },
        )

    def listing(key: str, row: dict, variant: dict, **extra: Any) -> dict:
        previous[key] = row
        return {
            "key": key,
            "own_variant_id": str(variant["id"]),
            "variant_label": variant.get("size_text") or variant.get("sku"),
            "status": QUEUED,
            "price_lkr": _number(row.get("effective_price_lkr")),
            "previous_price_lkr": _number(row.get("effective_price_lkr")),
            "observed_at": row.get("observed_at"),
            "stock_state": row.get("stock_state"),
            "flags": [],
            **extra,
        }

    for store in stores.values():
        if not store.is_own or store.id != str(product["store_id"]):
            continue
        for variant in variants:
            entry(store)["listings"].append(
                listing(
                    f"own:{variant['id']}",
                    variant,
                    variant,
                    title=product.get("title"),
                    url=product.get("source_url"),
                )
            )

    for match in matches:
        offer = by_offer.get(str(match["offer_id"]))
        store = stores.get(str(match["store_id"]))
        variant = by_variant.get(str(match["own_variant_id"]))
        if not offer or not store or not variant or store.is_own:
            continue
        item = listing(
            f"match:{match['id']}",
            offer,
            variant,
            offer_id=str(offer["id"]),
            title=offer.get("title"),
            url=offer.get("source_url"),
            match_state=match.get("state"),
            confidence=match.get("confidence"),
        )
        item["flags"] = suspect_flags(variant, offer)
        entry(store)["listings"].append(item)

    for store in stores.values():
        if not store.is_own and store.id not in entries:
            entry(store)["status"] = NOT_MATCHED

    ordered = sorted(
        entries.values(),
        key=lambda item: (not item["is_own"], item["status"] == NOT_MATCHED, item["domain"]),
    )
    return ordered, stores, previous, product


# ------------------------------------------------------------------- reading ----


def read_one_store(
    entry: dict,
    store: StoreConfig,
    previous: dict[str, dict],
    product: dict,
    *,
    db: Any,
    stop_check: Callable[[], bool],
    client: PoliteHttp | None = None,
    transport_options: dict | None = None,
) -> dict[str, tuple[check_reads.Read, dict | None]]:
    """listing key -> (the read, the price fields for its variant or None)."""
    own_client = client or PoliteHttp(
        timeout_sec=REQUEST_TIMEOUT_SEC,
        rate_limit_budget_sec=RATE_LIMIT_WAIT_SEC,
        host_cooldowns=DbHostCooldownStore(db),
        stop_check=stop_check,
    )
    transport = check_reads.transport_for(
        store, own_client, db=db, stop_check=stop_check, **(transport_options or {})
    )
    pages: dict[str, check_reads.Listing] = {}
    results: dict[str, tuple[check_reads.Read, dict | None]] = {}
    shopify = store.extraction_route.startswith("shopify_feed")
    woo = store.extraction_route.startswith("woo")
    try:
        for item in entry["listings"]:
            row = previous[item["key"]]
            read_key = _read_key(
                store, row, own_handle=str(product.get("handle") or "") if store.is_own else None
            )
            if read_key not in pages:
                if stop_check():
                    pages[read_key] = check_reads.Listing(
                        check_reads.Read(check_reads.FAILED, message="the check ran out of time"), {}
                    )
                elif not read_key:
                    pages[read_key] = check_reads.Listing(
                        check_reads.Read(check_reads.FAILED, message="no saved link"), {}
                    )
                elif shopify:
                    pages[read_key] = check_reads.read_shopify(own_client, transport, store, read_key)
                elif woo:
                    pages[read_key] = check_reads.read_woo(own_client, transport, store, read_key)
                else:
                    pages[read_key] = check_reads.read_custom(own_client, transport, store, read_key)
            page = pages[read_key]
            read = page.read
            if read.status != check_reads.PRICE_READ:
                results[item["key"]] = (read, None)
                continue
            if shopify:
                variant_id = str(row.get("external_variant_id") or row.get("variant_key") or "")
                fields = page.variants.get(variant_id)
            elif woo:
                fields = page.variants.get(read_key)
            else:
                fields = page.variants.get(str(row.get("variant_key") or ""))
                if fields is None and len(page.variants) == 1:
                    fields = next(iter(page.variants.values()))
            if fields is None:
                status = check_reads.GONE if shopify else check_reads.FAILED
                read = check_reads.Read(status, method=read.method, message="variant not on the page")
            results[item["key"]] = (read, fields)
    finally:
        if transport is not None:
            transport.close()
        if client is None:
            own_client.close()
    return results


# ------------------------------------------------------------------- writing ----


def _write_price(
    item: dict,
    row: dict,
    fields: dict,
    store: StoreConfig,
    *,
    check_id: str,
    db: Any,
) -> bool:
    """Persist one successful read. True when price or stock actually changed."""
    observed_at = _now()
    is_own = item["key"].startswith("own:")
    fields = dict(fields)
    stock_unread = fields.get("stock_state") == "unknown"
    if stock_unread:
        fields["stock_state"] = row.get("stock_state") or "unknown"
    changed = (
        _number(row.get("effective_price_lkr")) != _number(fields.get("effective_price_lkr"))
        or _number(row.get("compare_at_lkr")) != _number(fields.get("compare_at_lkr"))
        or str(row.get("stock_state")) != str(fields.get("stock_state"))
    )
    update = {"observed_at": observed_at}
    low_stock = {"low_stock_left": fields.pop("low_stock_left")} if "low_stock_left" in fields else {}
    if not is_own:
        update.update(low_stock)
        # A read that showed no stock is not evidence of an unbroken out-of-stock run.
        update["out_of_stock_since"] = (
            None
            if stock_unread
            else offer_status.out_of_stock_since(row, fields.get("stock_state"), observed_at)
        )
    if changed:
        update.update(fields)
    if is_own:
        update.pop("original_price_text", None)
    else:
        current = {**row, **fields, **update}
        if changed or current.get("low_stock_left") != row.get("low_stock_left") or (
            offer_status.crossed_long_out(row, current)
        ):
            # The event first: if this fails, the old row is still there and the
            # next check or scan sees the same change again.
            route = str(row.get("extraction_route") or store.extraction_route)
            built = events.build_change_events(
                [row],
                [current],
                store_id=store.id,
                scan_id=None,
                result=ExtractionResult(
                    store_domain=store.domain,
                    route=route,
                    scope="tracked",
                    status="complete",
                ),
                baseline_exists=False,
                observed_at=observed_at,
                status_offer_ids=repo.matched_offer_ids(store.id, db=db),
            )["events"]
            if built:
                repo.record_events_bulk(
                    [{**event, "check_id": check_id} for event in built], db=db
                )
    repo.update_row(repo.OWN_VARIANTS if is_own else repo.OFFERS, str(row["id"]), update, db=db)
    row.update(update)
    item["observed_at"] = observed_at
    item["price_lkr"] = _number(fields.get("effective_price_lkr"))
    item["stock_state"] = fields.get("stock_state")
    return changed


def apply_results(
    entry: dict,
    store: StoreConfig,
    results: dict,
    previous: dict[str, dict],
    *,
    check_id: str,
    db: Any,
) -> bool:
    changed = False
    for item in entry["listings"]:
        read, fields = results[item["key"]]
        item["status"] = read.status
        item["method"] = read.method
        item["message"] = read.message
        item["retry_after_sec"] = read.retry_after_sec
        if read.status != check_reads.PRICE_READ or fields is None:
            continue
        row = previous[item["key"]]
        if store.extraction_route.startswith("shopify_feed"):
            saved = _number(row.get("effective_price_lkr"))
            new = _number(fields.get("effective_price_lkr"))
            low, high = CURRENCY_RATIO
            if not new or not saved or not low <= new / saved <= high:
                item["status"] = UNVERIFIED
                item["unverified_price"] = new
                item["message"] = "price is far from the saved one; not saved"
                continue
        # One offer can be matched to two of our variants: write it once.
        changed = _write_price(item, row, fields, store, check_id=check_id, db=db) or changed
    statuses = [item["status"] for item in entry["listings"]]
    for status in (
        check_reads.BLOCKED,
        check_reads.FAILED,
        UNVERIFIED,
        check_reads.PRICE_READ,
        check_reads.GONE,
    ):
        if status in statuses:
            entry["status"] = status
            break
    return changed


def _final_status(entries: list[dict]) -> str:
    statuses = [item["status"] for entry in entries for item in entry["listings"]]
    good = {check_reads.PRICE_READ, check_reads.GONE}
    if all(status in good for status in statuses):
        return "complete"
    return "partial" if any(status in good for status in statuses) else "failed"


# ------------------------------------------------------------------- running ----


def _new_db() -> Any:
    """A client per reader thread: one shared HTTP/2 client is not thread safe."""
    from supabase import create_client

    return create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])


def run_check(
    check: dict,
    *,
    db: Any,
    db_factory: Callable[[], Any] | None = None,
    reader: Callable[..., dict] = read_one_store,
    deadline_sec: float = CHECK_DEADLINE_SEC,
) -> str:
    if check.get("product_handle"):
        # Add by link: the product is not registered yet, so there is nothing to price.
        from product_intel import new_product

        return new_product.run_add(check, db=db)
    check_id = str(check["id"])
    factory = db_factory or _new_db
    deadline = time.monotonic() + deadline_sec

    def stop_check() -> bool:
        return time.monotonic() >= deadline

    entries, stores, previous, product = plan_stores(check, db=db)
    repo.update_check(check_id, {"stores": entries}, db=db)
    pending = [entry for entry in entries if entry["listings"]]
    changed = False
    with ThreadPoolExecutor(max_workers=max(1, len(pending))) as pool:
        futures = {}
        for entry in pending:
            store = stores[entry["store_id"]]
            future = pool.submit(
                lambda entry=entry, store=store: reader(
                    entry,
                    store,
                    previous,
                    product,
                    db=factory(),
                    stop_check=stop_check,
                )
            )
            futures[future] = (entry, store)
        for future in as_completed(futures):
            entry, store = futures[future]
            try:
                results = future.result()
                changed = (
                    apply_results(entry, store, results, previous, check_id=check_id, db=db)
                    or changed
                )
            except Exception:  # noqa: BLE001 - one store never fails the others
                logger.exception("price check failed for %s", store.domain)
                entry["status"] = check_reads.FAILED
                for item in entry["listings"]:
                    if item["status"] == QUEUED:
                        item["status"] = check_reads.FAILED
                        item["message"] = "the read failed"
            repo.update_check(check_id, {"stores": entries, "changed": changed}, db=db)

    status = _final_status(entries)
    if changed:
        # Once per check: the price list rebuilds its snapshot from this token.
        try:
            repo.bump_data_epoch(f"check:{check_id}", db=db)
        except Exception:  # noqa: BLE001 - the prices are already saved
            logger.warning("could not bump the Product Intel data epoch", exc_info=True)
    repo.update_check(
        check_id,
        {"status": status, "stores": entries, "changed": changed, "finished_at": _now()},
        db=db,
    )
    return status


def process_next_check(
    worker_id: str,
    *,
    db: Any,
    db_factory: Callable[[], Any] | None = None,
) -> bool:
    """Claim and run one queued check. False when there was none."""
    cutoff = datetime.now(timezone.utc) - timedelta(seconds=STALE_AFTER_SEC)
    repo.close_stale_checks(cutoff.isoformat(), db=db)
    check = repo.claim_next_check(worker_id, db=db)
    if not check:
        return False
    try:
        status = run_check(check, db=db, db_factory=db_factory)
        logger.info("price check %s finished: %s", check["id"], status)
    except Exception as exc:  # noqa: BLE001 - a check never kills the worker
        logger.exception("price check %s failed", check["id"])
        repo.update_check(
            str(check["id"]),
            {"status": "failed", "error_message": type(exc).__name__, "finished_at": _now()},
            db=db,
        )
    return True
