"""Database access for Product Intel.

The module is deliberately thin: it owns table names, conflict keys and the
scan finalisation rules, but no HTTP, parsing or matching. Every function takes
an optional ``db`` so tests can use an in-memory fake without a real database.

No function here is called by the existing Analyzer or Competitor Intel paths.
"""

from __future__ import annotations

import logging
import time
from datetime import datetime, timezone
from typing import Any, Callable, Iterable

from db.client import get_db
from product_intel import offer_status
from product_intel.errors import is_transient_error
from product_intel.polite_http import normalise_host
from product_intel import company_vocab
from product_intel.priority_brands import DEFAULT_PRIORITY_BRANDS

logger = logging.getLogger(__name__)

# PostgREST accepts a multi-row insert/upsert; 200 keeps the body small and far
# below the default request limits while cutting round trips by two orders of
# magnitude.
BULK_CHUNK_SIZE = 200
# A match row carries the full evidence JSON (barcodes, token lists, sizes), so
# 200 rows in one statement can exceed the server statement timeout on a store
# with tens of thousands of candidates. 50 keeps each statement small.
MATCH_CHUNK_SIZE = 50
BULK_ATTEMPTS = 3
REST_PAGE_SIZE = 1000

STORES = "product_intel_stores"
SCANS = "product_intel_scans"
STORE_SCANS = "product_intel_store_scans"
JOBS = "product_intel_scan_jobs"
OWN_PRODUCTS = "product_intel_own_products"
OWN_VARIANTS = "product_intel_own_variants"
OFFERS = "product_intel_offers"
THUMBNAILS = "product_intel_thumbnails"
EVENTS = "product_intel_events"
MATCHES = "product_intel_matches"
REVIEW_DECISIONS = "product_intel_review_decisions"
BRAND_ALIASES = "product_intel_brand_aliases"
EXCLUSION_RULES = "product_intel_exclusion_rules"
BRAND_LISTINGS = "product_intel_brand_listings"
SPEND_LEDGER = "product_intel_spend_ledger"
READ_URLS = "product_intel_read_urls"
DATA_EPOCH = "product_intel_data_epoch"
HOST_COOLDOWNS = "product_intel_host_cooldowns"
FEED_CHECKPOINTS = "product_intel_feed_checkpoints"
BRIGHTDATA_USAGE = "product_intel_brightdata_usage"
BRIGHTDATA_REQUESTS = "product_intel_brightdata_requests"
SET_HOST_COOLDOWN_RPC = "set_product_intel_host_cooldown"
RESERVE_BRIGHTDATA_RPC = "reserve_product_intel_brightdata_credit"
RECORD_BRIGHTDATA_FAILURE_RPC = "record_product_intel_brightdata_failure"

# Keys in the shared public.settings table. The prefix keeps Product Intel out of
# every other feature's namespace and lets the list be edited without a deploy.
PRIORITY_BRANDS_KEY = "product_intel_priority_brands"

ACTIVE_SCAN_STATUSES = ("queued", "running")
ACTIVE_JOB_STATUSES = ("queued", "running")
STORE_TERMINAL_STATUSES = (
    "complete",
    "partial",
    "blocked",
    "failed",
    "not_checked",
)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _timestamp_to_iso(value: float) -> str:
    return datetime.fromtimestamp(float(value), tz=timezone.utc).isoformat()


def _iso_to_timestamp(value: Any) -> float | None:
    """A stored TIMESTAMPTZ as a POSIX timestamp; tolerant of both shapes.

    PostgREST returns ``2026-01-01T00:00:00+00:00`` for a TIMESTAMPTZ, but a
    plain upsert in a test fake may keep whatever float it was given.
    """
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip()
    try:
        return float(text)
    except ValueError:
        pass
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.timestamp()


def _client(db: Any = None):
    return db or get_db()


def _data(response: Any) -> list[dict]:
    data = getattr(response, "data", None)
    if data is None:
        return []
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        return [data]
    return []


def _chunks(records: list[dict], size: int) -> Iterable[list[dict]]:
    step = max(1, int(size))
    for index in range(0, len(records), step):
        yield records[index:index + step]


def _with_retry(operation: Callable[[], Any], *, attempts: int = BULK_ATTEMPTS) -> Any:
    last_error: BaseException | None = None
    for attempt in range(1, attempts + 1):
        try:
            return operation()
        except Exception as exc:  # noqa: BLE001 - only transient errors retry
            last_error = exc
            if not is_transient_error(exc) or attempt >= attempts:
                raise
            time.sleep(0.75 * attempt)
    raise last_error or RuntimeError("bulk operation failed")


def _one_per_key(records: list[dict], on_conflict: str) -> list[dict]:
    """One record per conflict key; the last one read wins.

    A store can list the same product twice in one scan (for example the same
    page reached from two listings). Sending both in one upsert makes Postgres
    refuse the whole batch ("ON CONFLICT DO UPDATE command cannot affect row a
    second time"), which failed a complete watsans.lk scan at the save step.
    """
    columns = [column.strip() for column in str(on_conflict or "").split(",") if column.strip()]
    if not columns:
        return [dict(record) for record in records]
    # Only records that carry every key column can be told apart here; a record
    # whose key is filled in by the database is passed through untouched.
    latest: dict[tuple, dict] = {}
    out: list[dict] = []
    for record in records:
        key = tuple(record.get(column) for column in columns)
        if any(part is None for part in key):
            out.append(dict(record))
            continue
        if key in latest:
            out[out.index(latest[key])] = latest[key] = dict(record)
        else:
            latest[key] = dict(record)
            out.append(latest[key])
    return out


def bulk_upsert(
    table: str,
    records: list[dict],
    *,
    on_conflict: str,
    db: Any = None,
    chunk_size: int = BULK_CHUNK_SIZE,
    stop_check: Callable[[], bool] | None = None,
) -> dict[str, Any]:
    """Upsert in chunks. Returns rows written, chunks and whether it stopped."""
    client = _client(db)
    written: list[dict] = []
    chunks = 0
    stopped = False
    for chunk in _chunks(_one_per_key(records, on_conflict), chunk_size):
        if stop_check and stop_check():
            stopped = True
            break
        rows = _with_retry(
            lambda chunk=chunk: _data(
                client.table(table).upsert(chunk, on_conflict=on_conflict).execute()
            )
        )
        written.extend(rows)
        chunks += 1
    return {"rows": written, "chunks": chunks, "stopped": stopped}


IN_LIST_CHUNK = 100


def _select_pages(
    table: str,
    *,
    select: str,
    filters: tuple[tuple[str, list[Any]], ...],
    order: str | None,
    desc: bool,
    db: Any,
    page_size: int,
    max_rows: int | None,
) -> list[dict]:
    """Keyset pagination on ``id``.

    A deep ``offset`` makes Postgres scan every skipped row (offset 75 000 on a
    77 000-row store timed out at 2 minutes). ``id > last`` is indexed and each
    page stays cheap regardless of depth.
    """
    rows: list[dict] = []
    order_column = order or "id"
    last_value = None
    while True:
        query = _client(db).table(table).select(select)
        for column, values in filters:
            query = query.in_(column, list(values))
        if last_value is not None:
            query = query.gt(order_column, last_value)
        query = query.order(order_column, desc=desc).limit(page_size)
        page = _data(query.execute())
        if not page:
            break
        rows.extend(page)
        if len(page) < page_size:
            break
        if max_rows is not None and len(rows) >= max_rows:
            return rows[:max_rows]
        last_value = page[-1].get(order_column)
        if last_value is None:
            break
    return rows


# Columns the WORKER reads for matching, per table.
#
# The matcher, the automatic rules and the change-event builder read a bounded
# set of fields from each of these tables, and `select=*` therefore shipped
# columns nothing on the path consumes. The one that matters is
# `product_intel_matches.evidence`: it is the largest column in the schema
# (48 MB of the 67 MB the rejected rows hold) and the only place a read needs it
# is the rule pass, which uses it to decide a row it was handed.
#
# Each list below is derived from what `matching.py`, `auto_rules.py`,
# `matching_service.py`, `events.py` and `known_brands.py` actually read, so a read
# with these columns produces the same decisions as `select=*` did.
OFFER_MATCH_COLUMNS = (
    "id,store_id,external_product_id,variant_key,title,brand_key,brand_raw,"
    "product_type,gtin,manufacturer_code,variant_text,size_text,size_value,size_unit,"
    "country_edition,source_url,stock_state,regular_price_text,sale_price_text,"
    "original_price_text,currency,price_lkr,compare_at_lkr,effective_price_lkr,"
    "observed_at,removed_at,missing_full_scans,first_missing_scan_id,"
    "first_seen_scan_id,last_seen_scan_id,extraction_route,image_url,"
    "out_of_stock_since,preorder,low_stock_left,gone_confirmed_at"
)

OWN_VARIANT_MATCH_COLUMNS = (
    "id,own_product_id,external_variant_id,sku,barcode,gtin,manufacturer_code,"
    "brand_key,title,options,size_text,size_value,size_unit,country_edition,"
    "regular_price_text,sale_price_text,currency,price_lkr,compare_at_lkr,"
    "effective_price_lkr,stock_state,stock_source,source_url,image_url,observed_at,"
    "manual_exclusion_reason"
)

OWN_PRODUCT_COLUMNS = (
    "id,store_id,external_product_id,handle,title,vendor,brand_key,product_type,"
    "source_url,image_source_url,first_seen_scan_id,last_seen_scan_id,last_observed_at"
)

# A match row minus `evidence`. Used where the rules are NOT run — notably a
# tracked scan for a store with no changed offers, which only needs the existing
# rows to decide what to skip.
MATCH_KEY_COLUMNS = (
    "id,own_variant_id,store_id,offer_id,state,confidence,reason,decision_detail,"
    "system_rule,reviewed_by,reviewed_at,review_note,evidence_hash,created_at,"
    "updated_at,first_seen_scan_id,last_seen_scan_id"
)

# The full row, including `evidence`, for the one path that decides rows.
MATCH_RULE_COLUMNS = f"{MATCH_KEY_COLUMNS},evidence"


def select_all(
    table: str,
    *,
    select: str = "*",
    filters: Iterable[tuple[str, Iterable[Any]]] = (),
    order: str | None = None,
    desc: bool = False,
    db: Any = None,
    page_size: int = REST_PAGE_SIZE,
    max_rows: int | None = None,
) -> list[dict]:
    """Read every row, past the row cap and past URL-length limits.

    Long ``in_`` lists are split because a 1,200-UUID filter makes a URL that
    PostgREST rejects with an unparseable ``Bad Request``.
    """
    prepared = tuple((column, list(values)) for column, values in filters)
    long_filters = [item for item in prepared if len(item[1]) > IN_LIST_CHUNK]
    if not long_filters:
        return _select_pages(
            table,
            select=select,
            filters=prepared,
            order=order,
            desc=desc,
            db=db,
            page_size=page_size,
            max_rows=max_rows,
        )

    column, values = long_filters[0]
    rows: list[dict] = []
    seen: set[str] = set()
    for index in range(0, len(values), IN_LIST_CHUNK):
        chunk_values = values[index:index + IN_LIST_CHUNK]
        chunk_filters = tuple(
            (name, chunk_values if name == column else items) for name, items in prepared
        )
        for row in _select_pages(
            table,
            select=select,
            filters=chunk_filters,
            order=order,
            desc=desc,
            db=db,
            page_size=page_size,
            max_rows=None,
        ):
            identity = str(row.get("id") or f"{row.get('own_product_id')}:{row.get('external_variant_id')}")
            if identity in seen:
                continue
            seen.add(identity)
            rows.append(row)
        if max_rows is not None and len(rows) >= max_rows:
            return rows[:max_rows]
    return rows


def is_duplicate_error(exc: BaseException) -> bool:
    """True for a Postgres unique violation surfaced by the client."""
    code = getattr(exc, "code", None) or getattr(exc, "status_code", None)
    if str(code) in ("23505",):
        return True
    text = str(exc).lower()
    return "duplicate key" in text or "23505" in text


# ----------------------------------------------------------------- stores -----


def list_stores(*, enabled_only: bool = True, db: Any = None) -> list[dict]:
    query = _client(db).table(STORES).select("*")
    if enabled_only:
        query = query.eq("is_enabled", True)
    return _data(query.order("domain").execute())


def get_store(store_id: str, *, db: Any = None) -> dict | None:
    rows = _data(
        _client(db).table(STORES).select("*").eq("id", store_id).limit(1).execute()
    )
    return rows[0] if rows else None


def get_store_by_domain(domain: str, *, db: Any = None) -> dict | None:
    rows = _data(
        _client(db).table(STORES).select("*").eq("domain", domain).limit(1).execute()
    )
    return rows[0] if rows else None


# ----------------------------------------------------------------- scans -----


def create_scan(scan: dict, store_rows: Iterable[dict], *, db: Any = None) -> dict:
    """Insert the parent scan and one store result row per selected store."""
    client = _client(db)
    parent = _data(client.table(SCANS).insert(dict(scan)).execute())
    rows = [dict(row) for row in store_rows]
    if rows:
        client.table(STORE_SCANS).insert(rows).execute()
    return parent[0] if parent else dict(scan)


def get_scan(scan_id: str, *, db: Any = None) -> dict | None:
    rows = _data(
        _client(db).table(SCANS).select("*").eq("id", scan_id).limit(1).execute()
    )
    return rows[0] if rows else None


def list_scans(*, limit: int = 20, db: Any = None) -> list[dict]:
    return _data(
        _client(db)
        .table(SCANS)
        .select("*")
        .order("created_at", desc=True)
        .limit(limit)
        .execute()
    )


def list_scan_store_rows(scan_id: str, *, db: Any = None) -> list[dict]:
    return _data(
        _client(db).table(STORE_SCANS).select("*").eq("scan_id", scan_id).execute()
    )


def list_store_scans_for_store(store_id: str, *, db: Any = None) -> list[dict]:
    return _data(
        _client(db)
        .table(STORE_SCANS)
        .select("*")
        .eq("store_id", store_id)
        .order("finished_at", desc=True)
        .execute()
    )


def has_previous_complete_full_scan(
    store_id: str,
    before_scan_id: str,
    *,
    db: Any = None,
) -> bool:
    for row in list_store_scans_for_store(store_id, db=db):
        if str(row.get("scan_id") or "") == str(before_scan_id):
            continue
        if (
            str(row.get("status") or "") == "complete"
            and str(row.get("scope") or "") == "full_catalogue"
        ):
            return True
    return False


def last_complete_full_scan(
    store_id: str,
    *,
    before_scan_id: str | None = None,
    db: Any = None,
) -> dict | None:
    """The store's newest Complete full-catalogue scan, or None.

    Used for expected totals and for the header's "Our catalogue" figure: a
    blocked or partial scan must never replace the last known complete count.
    """
    for row in list_store_scans_for_store(store_id, db=db):
        if before_scan_id and str(row.get("scan_id") or "") == str(before_scan_id):
            continue
        if (
            str(row.get("status") or "") == "complete"
            and str(row.get("scope") or "") == "full_catalogue"
        ):
            return row
    return None


def mark_scan_running(scan_id: str, *, db: Any = None) -> bool:
    """Move a queued parent scan to running. A second call is a no-op."""
    rows = _data(
        _client(db)
        .table(SCANS)
        .update({"status": "running", "started_at": _now_iso(), "updated_at": _now_iso()})
        .eq("id", scan_id)
        .eq("status", "queued")
        .execute()
    )
    return bool(rows)


def update_store_scan(
    scan_id: str,
    store_id: str,
    fields: dict,
    *,
    db: Any = None,
) -> bool:
    payload = dict(fields)
    payload.setdefault("updated_at", _now_iso())
    rows = _data(
        _client(db)
        .table(STORE_SCANS)
        .update(payload)
        .eq("scan_id", scan_id)
        .eq("store_id", store_id)
        .execute()
    )
    return bool(rows)


def update_store_scan_status(
    scan_id: str,
    store_id: str,
    status: str,
    *,
    extra: dict | None = None,
    db: Any = None,
) -> bool:
    fields = {"status": status, "finished_at": _now_iso()}
    if extra:
        fields.update(extra)
    return update_store_scan(scan_id, store_id, fields, db=db)


def finalize_scan(scan_id: str, *, db: Any = None) -> dict | None:
    """Set the parent status once every store row is terminal.

    Returns the updated parent row, or ``None`` while any store is still queued
    or running. Safe to call from every job: the guarded update only touches a
    parent that is still queued/running.
    """
    parent = get_scan(scan_id, db=db)
    if parent is None:
        return None
    if str(parent.get("status") or "") not in ACTIVE_SCAN_STATUSES:
        return parent

    store_rows = list_scan_store_rows(scan_id, db=db)
    if not store_rows:
        return parent
    statuses = [str(row.get("status") or "") for row in store_rows]
    if any(status in ACTIVE_JOB_STATUSES for status in statuses):
        return None
    if any(status not in STORE_TERMINAL_STATUSES for status in statuses):
        return None

    if all(status == "complete" for status in statuses):
        status = "complete"
    elif all(status in ("failed", "blocked") for status in statuses):
        status = "failed"
    elif parent.get("stop_requested_at"):
        status = "stopped"
    else:
        status = "partial"

    rows = _data(
        _client(db)
        .table(SCANS)
        .update(
            {
                "status": status,
                "finished_at": _now_iso(),
                "updated_at": _now_iso(),
            }
        )
        .eq("id", scan_id)
        .in_("status", list(ACTIVE_SCAN_STATUSES))
        .execute()
    )
    return rows[0] if rows else get_scan(scan_id, db=db)


def request_scan_stop(scan_id: str, user_id: str | None, *, db: Any = None) -> dict | None:
    """Record a stop and mark every queued/running store job for cancellation."""
    client = _client(db)
    now = _now_iso()
    rows = _data(
        client.table(SCANS)
        .update(
            {
                "stop_requested_at": now,
                "stop_requested_by": user_id,
                "updated_at": now,
            }
        )
        .eq("id", scan_id)
        .in_("status", list(ACTIVE_SCAN_STATUSES))
        .execute()
    )
    client.table(JOBS).update(
        {"cancel_requested": True, "updated_at": now}
    ).eq("scan_id", scan_id).in_("status", list(ACTIVE_JOB_STATUSES)).execute()
    return rows[0] if rows else get_scan(scan_id, db=db)


# ------------------------------------------------------------------ jobs -----


def create_scan_job(job: dict, *, db: Any = None) -> dict | None:
    """Insert one store job. A duplicate active store is a normal refusal."""
    try:
        rows = _data(_client(db).table(JOBS).insert(dict(job)).execute())
        return rows[0] if rows else dict(job)
    except Exception as exc:  # noqa: BLE001 - duplicate is a business result
        if is_duplicate_error(exc):
            return None
        raise


def get_scan_job(job_id: str, *, db: Any = None) -> dict | None:
    rows = _data(
        _client(db).table(JOBS).select("*").eq("id", job_id).limit(1).execute()
    )
    return rows[0] if rows else None


def list_scan_jobs(scan_id: str, *, db: Any = None) -> list[dict]:
    return _data(
        _client(db).table(JOBS).select("*").eq("scan_id", scan_id).execute()
    )


def active_job_for_store(store_id: str, *, db: Any = None) -> dict | None:
    rows = _data(
        _client(db)
        .table(JOBS)
        .select("*")
        .eq("store_id", store_id)
        .in_("status", list(ACTIVE_JOB_STATUSES))
        .limit(1)
        .execute()
    )
    return rows[0] if rows else None


def claim_next_job(worker_id: str, *, db: Any = None) -> dict | None:
    rows = _data(
        _client(db).rpc(
            "claim_next_product_intel_job", {"p_worker_id": worker_id}
        ).execute()
    )
    return rows[0] if rows else None


def heartbeat_job(
    job_id: str,
    worker_id: str,
    *,
    details: dict | None = None,
    db: Any = None,
) -> bool:
    now = _now_iso()
    payload = {"heartbeat_at": now, "updated_at": now}
    if details is not None:
        payload["details"] = dict(details)
    rows = _data(
        _client(db)
        .table(JOBS)
        .update(payload)
        .eq("id", job_id)
        .eq("worker_id", worker_id)
        .eq("status", "running")
        .execute()
    )
    return bool(rows)


def finish_job(
    job_id: str,
    worker_id: str,
    status: str,
    *,
    error_class: str | None = None,
    error_message: str | None = None,
    details: dict | None = None,
    db: Any = None,
) -> bool:
    payload = {
        "status": status,
        "finished_at": _now_iso(),
        "updated_at": _now_iso(),
        "error_class": error_class,
        "error_message": error_message,
    }
    if details is not None:
        payload["details"] = details
    rows = _data(
        _client(db)
        .table(JOBS)
        .update(payload)
        .eq("id", job_id)
        .eq("worker_id", worker_id)
        .eq("status", "running")
        .execute()
    )
    return bool(rows)


def close_scan_job(
    job_id: str,
    status: str,
    *,
    error_class: str | None = None,
    error_message: str | None = None,
    db: Any = None,
) -> bool:
    rows = _data(
        _client(db)
        .table(JOBS)
        .update(
            {
                "status": status,
                "finished_at": _now_iso(),
                "updated_at": _now_iso(),
                "error_class": error_class,
                "error_message": error_message,
            }
        )
        .eq("id", job_id)
        .execute()
    )
    return bool(rows)


def mark_job_cancelled(job_id: str, *, db: Any = None) -> bool:
    rows = _data(
        _client(db)
        .table(JOBS)
        .update({"cancel_requested": True, "updated_at": _now_iso()})
        .eq("id", job_id)
        .execute()
    )
    return bool(rows)


def list_stale_running_jobs(cutoff_iso: str, *, db: Any = None) -> list[dict]:
    rows = _data(
        _client(db)
        .table(JOBS)
        .select("id,scan_id,store_id,worker_id,status,started_at,heartbeat_at")
        .eq("status", "running")
        .execute()
    )
    stale = []
    for row in rows:
        heartbeat = row.get("heartbeat_at") or row.get("started_at")
        if heartbeat and str(heartbeat) < cutoff_iso:
            stale.append(row)
    return stale


def close_stale_job(job: dict, *, stopped: bool = False, db: Any = None) -> bool:
    payload = (
        {
            "status": "stopped",
            "error_class": "stopped",
            "error_message": "Stopped by user; the worker went offline",
            "finished_at": _now_iso(),
            "updated_at": _now_iso(),
        }
        if stopped
        else {
            "status": "failed",
            "error_class": "stale",
            "error_message": "Confirmed dead or timed-out Product Intel worker",
            "finished_at": _now_iso(),
            "updated_at": _now_iso(),
        }
    )
    rows = _data(
        _client(db)
        .table(JOBS)
        .update(payload)
        .eq("id", job["id"])
        .eq("status", "running")
        .execute()
    )
    return bool(rows)


# ----------------------------------------------------------- host cooldown ----


def _scalar_from_rpc(response: Any, name: str = "") -> Any:
    """The single value an RPC returned, whatever shape the client used.

    ``_data()`` only understands a row set (list/dict) and returns ``[]`` for a
    bare JSON scalar. A function declared ``RETURNS TIMESTAMPTZ`` returns exactly
    that scalar, so reading it through ``_data()`` discarded it and the caller
    silently fell back to the non-atomic path. This reads both shapes.
    """
    data = getattr(response, "data", None)
    if isinstance(data, list):
        value = data[0] if data else None
    else:
        value = data
    if isinstance(value, dict) and name:
        return value.get(name)
    return value


def get_host_cooldown(host: str, *, db: Any = None) -> float | None:
    """The stored cooldown end for ``host`` as a POSIX timestamp, or None.

    The key is the normalized hostname, so the value survives worker restarts
    and is shared by every scan. A host with no row has no cooldown.
    """
    key = normalise_host(host)
    if not key:
        return None
    rows = _data(
        _client(db)
        .table(HOST_COOLDOWNS)
        .select("cooldown_until")
        .eq("host", key)
        .limit(1)
        .execute()
    )
    if not rows:
        return None
    return _iso_to_timestamp(rows[0].get("cooldown_until"))


def get_host_cooldown_last_at(host: str, *, db: Any = None) -> float | None:
    """When the host's cooldown row was last extended, as a POSIX timestamp.

    TELEMETRY ONLY. A 429 that extends the window stamps ``updated_at``, so this
    is the last observed 429 for that host — including one seen by an earlier
    scan or another worker. Nothing branches on it.
    """
    key = normalise_host(host)
    if not key:
        return None
    rows = _data(
        _client(db)
        .table(HOST_COOLDOWNS)
        .select("updated_at")
        .eq("host", key)
        .limit(1)
        .execute()
    )
    if not rows:
        return None
    return _iso_to_timestamp(rows[0].get("updated_at"))


def set_host_cooldown(
    host: str,
    until_ts: float,
    *,
    reason: str | None = None,
    db: Any = None,
) -> float | None:
    """Persist a cooldown and return the effective end.

    Uses the SQL function so the extend-only rule is applied atomically: a
    shorter window never replaces a longer one, even when two workers race.
    Falls back to a plain upsert only when the function is not deployed yet, so a
    database that has not had migration 051 applied still works.
    """
    key = normalise_host(host)
    if not key:
        return None
    until_iso = _timestamp_to_iso(until_ts)
    client = _client(db)
    try:
        # `RETURNS TIMESTAMPTZ` comes back as a bare JSON scalar, not a row set,
        # so it must not be read through _data(). The function (not this Python)
        # is what makes the extend-only rule atomic across racing workers.
        value = _scalar_from_rpc(
            client.rpc(
                SET_HOST_COOLDOWN_RPC,
                {"p_host": key, "p_until": until_iso, "p_reason": reason},
            ).execute(),
            SET_HOST_COOLDOWN_RPC,
        )
        parsed = _iso_to_timestamp(value)
        if parsed is not None:
            return parsed
        logger.warning(
            "%s returned no value for %s; falling back to an extend-only upsert",
            SET_HOST_COOLDOWN_RPC,
            key,
        )
    except Exception:  # noqa: BLE001 - fall back to an extend-only upsert
        logger.warning(
            "%s unavailable for %s; falling back to an extend-only upsert",
            SET_HOST_COOLDOWN_RPC,
            key,
            exc_info=True,
        )

    # Fallback only: reached when the function is not deployed (migration 051
    # pending) or a transient error hit the RPC. It is NOT atomic — two workers
    # racing here can both read the same "current" and the later write wins — so
    # the SQL function stays the primary path.
    current = get_host_cooldown(key, db=db)
    if current is not None and current >= until_ts:
        # The stored window is already later; nothing to write.
        return current
    effective = max(until_ts, current or 0.0)
    _client(db).table(HOST_COOLDOWNS).upsert(
        {
            "host": key,
            "cooldown_until": _timestamp_to_iso(effective),
            "reason": reason,
            "updated_at": _now_iso(),
        },
        on_conflict="host",
    ).execute()
    return effective


def list_host_cooldowns(*, db: Any = None) -> list[dict]:
    """Every stored cooldown, for an operator and for tests."""
    return _data(
        _client(db).table(HOST_COOLDOWNS).select("*").order("cooldown_until", desc=True).execute()
    )


def clear_host_cooldown(host: str, *, db: Any = None) -> bool:
    """Remove one host's cooldown. Only an operator action calls this.

    The scraper itself never deletes a row: a stop request, a cancelled scan and
    a worker restart must all leave the window exactly as the server asked.
    """
    key = normalise_host(host)
    if not key:
        return False
    rows = _data(
        _client(db).table(HOST_COOLDOWNS).delete().eq("host", key).execute()
    )
    return bool(rows)


# ------------------------------------------------------------- catalogue -----


def get_own_product_by_external(
    store_id: str,
    external_product_id: str,
    *,
    db: Any = None,
) -> dict | None:
    rows = _data(
        _client(db)
        .table(OWN_PRODUCTS)
        .select("*")
        .eq("store_id", store_id)
        .eq("external_product_id", external_product_id)
        .limit(1)
        .execute()
    )
    return rows[0] if rows else None


def upsert_own_product(record: dict, *, db: Any = None) -> dict:
    rows = _data(
        _client(db)
        .table(OWN_PRODUCTS)
        .upsert(dict(record), on_conflict="store_id,external_product_id")
        .execute()
    )
    return rows[0] if rows else dict(record)


def upsert_own_variant(record: dict, *, db: Any = None) -> dict:
    rows = _data(
        _client(db)
        .table(OWN_VARIANTS)
        .upsert(dict(record), on_conflict="own_product_id,external_variant_id")
        .execute()
    )
    return rows[0] if rows else dict(record)


def upsert_own_products_bulk(
    records: list[dict],
    *,
    db: Any = None,
    chunk_size: int = BULK_CHUNK_SIZE,
    stop_check: Callable[[], bool] | None = None,
) -> dict[str, Any]:
    return bulk_upsert(
        OWN_PRODUCTS,
        records,
        on_conflict="store_id,external_product_id",
        db=db,
        chunk_size=chunk_size,
        stop_check=stop_check,
    )


def upsert_own_variants_bulk(
    records: list[dict],
    *,
    db: Any = None,
    chunk_size: int = BULK_CHUNK_SIZE,
    stop_check: Callable[[], bool] | None = None,
) -> dict[str, Any]:
    return bulk_upsert(
        OWN_VARIANTS,
        records,
        on_conflict="own_product_id,external_variant_id",
        db=db,
        chunk_size=chunk_size,
        stop_check=stop_check,
    )


def upsert_offers_bulk(
    records: list[dict],
    *,
    db: Any = None,
    chunk_size: int = BULK_CHUNK_SIZE,
    stop_check: Callable[[], bool] | None = None,
) -> dict[str, Any]:
    return bulk_upsert(
        OFFERS,
        records,
        on_conflict="store_id,external_product_id,variant_key",
        db=db,
        chunk_size=chunk_size,
        stop_check=stop_check,
    )


def upsert_matches_bulk(
    records: list[dict],
    *,
    db: Any = None,
    chunk_size: int = MATCH_CHUNK_SIZE,
    stop_check: Callable[[], bool] | None = None,
) -> dict[str, Any]:
    # ``edition_tie`` is a flag on an in-memory candidate; the table has no such column.
    records = [
        {key: value for key, value in row.items() if key != "edition_tie"} for row in records
    ]
    return bulk_upsert(
        MATCHES,
        records,
        on_conflict="own_variant_id,store_id,offer_id",
        db=db,
        chunk_size=chunk_size,
        stop_check=stop_check,
    )


def record_events_bulk(
    events: list[dict],
    *,
    db: Any = None,
    chunk_size: int = BULK_CHUNK_SIZE,
) -> dict[str, Any]:
    if not events:
        return {"rows": [], "chunks": 0, "stopped": False}
    return bulk_upsert(
        EVENTS,
        events,
        on_conflict="id",
        db=db,
        chunk_size=chunk_size,
    )


def list_own_products_for_store(store_id: str, *, db: Any = None) -> list[dict]:
    return select_all(
        OWN_PRODUCTS,
        select=OWN_PRODUCT_COLUMNS,
        filters=(("store_id", [store_id]),),
        db=db,
    )


def get_offer_by_key(
    store_id: str,
    external_product_id: str,
    variant_key: str,
    *,
    db: Any = None,
) -> dict | None:
    rows = _data(
        _client(db)
        .table(OFFERS)
        .select("*")
        .eq("store_id", store_id)
        .eq("external_product_id", external_product_id)
        .eq("variant_key", variant_key)
        .limit(1)
        .execute()
    )
    return rows[0] if rows else None


def upsert_offer(record: dict, *, db: Any = None) -> dict:
    rows = _data(
        _client(db)
        .table(OFFERS)
        .upsert(dict(record), on_conflict="store_id,external_product_id,variant_key")
        .execute()
    )
    return rows[0] if rows else dict(record)


def get_own_variant_by_external(
    own_product_id: str,
    external_variant_id: str,
    *,
    db: Any = None,
) -> dict | None:
    rows = _data(
        _client(db)
        .table(OWN_VARIANTS)
        .select("*")
        .eq("own_product_id", own_product_id)
        .eq("external_variant_id", external_variant_id)
        .limit(1)
        .execute()
    )
    return rows[0] if rows else None


def get_own_variant(variant_id: str, *, db: Any = None) -> dict | None:
    rows = _data(
        _client(db)
        .table(OWN_VARIANTS)
        .select("*")
        .eq("id", variant_id)
        .limit(1)
        .execute()
    )
    return rows[0] if rows else None


def list_own_variants(*, db: Any = None) -> list[dict]:
    return select_all(OWN_VARIANTS, select=OWN_VARIANT_MATCH_COLUMNS, db=db)


def get_offer(offer_id: str, *, db: Any = None) -> dict | None:
    rows = _data(
        _client(db).table(OFFERS).select("*").eq("id", offer_id).limit(1).execute()
    )
    return rows[0] if rows else None


def list_offers_for_store(store_id: str, *, db: Any = None) -> list[dict]:
    return select_all(
        OFFERS,
        select=OFFER_MATCH_COLUMNS,
        filters=(("store_id", [store_id]),),
        db=db,
    )


def mark_offer_missing(
    offer_id: str,
    *,
    missing_full_scans: int,
    first_missing_scan_id: str | None,
    removed_at: str | None = None,
    gone_confirmed_at: str | None = None,
    db: Any = None,
) -> bool:
    payload = {
        "missing_full_scans": int(missing_full_scans),
        "first_missing_scan_id": first_missing_scan_id,
        "updated_at": _now_iso(),
    }
    if removed_at is not None:
        payload["removed_at"] = removed_at
    if gone_confirmed_at is not None:
        payload["gone_confirmed_at"] = gone_confirmed_at
    rows = _data(
        _client(db)
        .table(OFFERS)
        .update(payload)
        .eq("id", offer_id)
        .execute()
    )
    return bool(rows)


def list_offers_without_brand_key(*, select: str, db: Any = None) -> list[dict]:
    """Offers whose ``brand_key`` is NULL, paged past the row cap."""
    rows: list[dict] = []
    last_id = None
    while True:
        query = _client(db).table(OFFERS).select(select).is_("brand_key", "null")
        if last_id is not None:
            query = query.gt("id", last_id)
        page = _data(query.order("id").limit(REST_PAGE_SIZE).execute())
        rows.extend(page)
        if len(page) < REST_PAGE_SIZE:
            return rows
        last_id = page[-1].get("id")


def list_offers(*, db: Any = None) -> list[dict]:
    return _data(_client(db).table(OFFERS).select("*").execute())


# -------------------------------------------------------- feed checkpoints ----


def get_feed_checkpoint(
    store_id: str,
    feed_pass: str,
    *,
    db: Any = None,
) -> dict | None:
    """The stored resume cursor for one store and feed pass, or None.

    Keyed by (store, pass) so the plain feed and the country=LK feed advance
    independently; they are different catalogues of the same store.
    """
    rows = _data(
        _client(db)
        .table(FEED_CHECKPOINTS)
        .select("*")
        .eq("store_id", store_id)
        .eq("feed_pass", feed_pass)
        .limit(1)
        .execute()
    )
    return rows[0] if rows else None


def upsert_feed_checkpoint(record: dict, *, db: Any = None) -> dict | None:
    """Write the cursor. The UNIQUE (store_id, feed_pass) constraint is the key."""
    payload = dict(record)
    payload.setdefault("updated_at", _now_iso())
    rows = _data(
        _client(db)
        .table(FEED_CHECKPOINTS)
        .upsert(payload, on_conflict="store_id,feed_pass")
        .execute()
    )
    return rows[0] if rows else None


def delete_feed_checkpoint(
    store_id: str,
    feed_pass: str,
    *,
    db: Any = None,
) -> bool:
    """Clear the cursor. Only a naturally finished catalogue calls this."""
    rows = _data(
        _client(db)
        .table(FEED_CHECKPOINTS)
        .delete()
        .eq("store_id", store_id)
        .eq("feed_pass", feed_pass)
        .execute()
    )
    return bool(rows)


# ------------------------------------------------------ bright data budget ----


def reserve_brightdata_credit(month_key: str, ceiling: int, *, db: Any = None) -> dict:
    """Reserve one credit for one attempted Bright Data request.

    The ceiling decision lives in the SQL function (migration 053), not here: it
    is the only place that can check and increment under one row lock, so two
    workers reserving at the same instant cannot both pass the ceiling.
    """
    month = str(month_key or "").strip()
    cap = max(0, int(ceiling))
    rows = _data(
        _client(db)
        .rpc(
            RESERVE_BRIGHTDATA_RPC,
            {"p_month_key": month, "p_ceiling": cap},
        )
        .execute()
    )
    row = rows[0] if rows else {}
    try:
        used = max(0, int(row.get("used") or 0))
    except (TypeError, ValueError):
        used = 0
    return {
        "allowed": bool(row.get("allowed")),
        "used": used,
        "remaining": max(0, cap - used),
        "ceiling": cap,
        "month_key": month,
    }


def record_brightdata_failure(month_key: str, *, db: Any = None) -> None:
    """Count a reserved credit that bought no usable page. Telemetry only."""
    _client(db).rpc(
        RECORD_BRIGHTDATA_FAILURE_RPC,
        {"p_month_key": str(month_key or "").strip()},
    ).execute()


def record_brightdata_request(entry: dict, *, db: Any = None) -> dict:
    """Write one audit row for an attempted request."""
    rows = _data(_client(db).table(BRIGHTDATA_REQUESTS).insert(dict(entry)).execute())
    return rows[0] if rows else dict(entry)


def stored_product_ids_for_scans(
    store_id: str,
    scan_ids: Iterable[str],
    *,
    is_own: bool,
    db: Any = None,
) -> set[str]:
    """Distinct external product ids stored by any of ``scan_ids``.

    Distinct ids, never a raw row sum: a product that appears on two pages (or
    two resumed runs) is one product. For our own catalogue the last run that
    saw a product owns its ``last_seen_scan_id``; for competitors each offer
    carries the ``scan_id`` that wrote it.
    """
    wanted = [str(scan_id) for scan_id in scan_ids if scan_id]
    if not wanted:
        return set()
    table = OWN_PRODUCTS if is_own else OFFERS
    owner_column = "last_seen_scan_id" if is_own else "scan_id"
    # select_all pages past PostgREST's 1,000-row cap and chunks a long IN list.
    # `id` comes along because the keyset pages on it; no other column is read.
    rows = select_all(
        table,
        select="id,external_product_id",
        filters=(("store_id", [store_id]), (owner_column, wanted)),
        db=db,
    )
    return {
        str(row.get("external_product_id") or "")
        for row in rows
        if str(row.get("external_product_id") or "")
    }


def brightdata_used_credits(month_key: str, *, db: Any = None) -> int:
    """Credits reserved this UTC month, across every store: a read-only total.

    The usage row has no store dimension, so our own store's spend counts for a
    competitor's reserve too. A missing month row is 0.
    """
    month = str(month_key or "").strip()
    if not month:
        return 0
    rows = _data(
        _client(db)
        .table(BRIGHTDATA_USAGE)
        .select("credits_reserved")
        .eq("month_key", month)
        .limit(1)
        .execute()
    )
    if not rows:
        return 0
    try:
        return max(0, int(rows[0].get("credits_reserved") or 0))
    except (TypeError, ValueError):
        return 0


def brightdata_used_recently(
    store_id: str,
    *,
    since_iso: str,
    db: Any = None,
) -> bool:
    """Whether this store made a Bright Data request at or after ``since_iso``.

    This is the durable "direct was blocked recently" marker: the feed cursor is
    DELETED on a Complete scan (``delete_feed_checkpoint``), so its last_429_at
    cannot be the only memory of why the fallback was used.
    """
    if not store_id or not since_iso:
        return False
    rows = _data(
        _client(db)
        .table(BRIGHTDATA_REQUESTS)
        .select("id")
        .eq("store_id", store_id)
        # Scan requests only. A one-product "Check price" read has no scan_id and
        # must not make the store's next full scan start on the paid path.
        .not_.is_("scan_id", "null")
        .gte("created_at", since_iso)
        .limit(1)
        .execute()
    )
    return bool(rows)


def offers_for_scans(
    store_id: str,
    scan_ids: Iterable[str],
    *,
    db: Any = None,
) -> list[dict]:
    """Offers written by any of ``scan_ids`` — the assembled catalogue.

    A resumed scan is read over several runs, and only the rows of those runs are
    part of this catalogue. This is what the final Complete run must compare
    against: scoped to the current run alone, every product read in an earlier
    attempt would look missing and eventually be removed.

    Follows the same keyset paging as the other list helpers, in id chunks, so a
    store with tens of thousands of offers does not build one huge IN list.
    """
    wanted = [str(scan_id) for scan_id in scan_ids if scan_id]
    if not wanted:
        return []
    # select_all pages past PostgREST's 1,000-row cap and chunks a long scan-id
    # list. Without this, a resumed competitor's assembled count stopped at
    # 1,000 rows and the 3% drift rule downgraded a whole catalogue to Partial.
    return select_all(
        OFFERS,
        select="*",
        filters=(("store_id", [store_id]), ("scan_id", wanted)),
        db=db,
    )


def upsert_thumbnail(record: dict, *, db: Any = None) -> dict:
    conflict = "own_product_id" if record.get("own_product_id") else "offer_id"
    rows = _data(
        _client(db)
        .table(THUMBNAILS)
        .upsert(dict(record), on_conflict=conflict)
        .execute()
    )
    return rows[0] if rows else dict(record)


# ----------------------------------------------------------------- events ----


def record_event(event: dict, *, db: Any = None) -> dict | None:
    try:
        rows = _data(_client(db).table(EVENTS).insert(dict(event)).execute())
        return rows[0] if rows else dict(event)
    except Exception as exc:  # noqa: BLE001 - duplicate event is a no-op
        if is_duplicate_error(exc):
            return None
        raise


def list_events(
    *,
    store_id: str | None = None,
    limit: int = 100,
    db: Any = None,
) -> list[dict]:
    query = _client(db).table(EVENTS).select("*")
    if store_id:
        query = query.eq("store_id", store_id)
    return _data(query.order("observed_at", desc=True).limit(limit).execute())


# -------------------------------------------------------------- matching -----


def upsert_match(record: dict, *, db: Any = None) -> dict:
    rows = _data(
        _client(db)
        .table(MATCHES)
        .upsert(dict(record), on_conflict="own_variant_id,store_id,offer_id")
        .execute()
    )
    return rows[0] if rows else dict(record)


def get_match(match_id: str, *, db: Any = None) -> dict | None:
    rows = _data(
        _client(db).table(MATCHES).select("*").eq("id", match_id).limit(1).execute()
    )
    return rows[0] if rows else None


def get_match_by_key(
    own_variant_id: str,
    store_id: str,
    offer_id: str,
    *,
    db: Any = None,
) -> dict | None:
    rows = _data(
        _client(db)
        .table(MATCHES)
        .select("*")
        .eq("own_variant_id", own_variant_id)
        .eq("store_id", store_id)
        .eq("offer_id", offer_id)
        .limit(1)
        .execute()
    )
    return rows[0] if rows else None


def list_matches_for_own_variant(variant_id: str, *, db: Any = None) -> list[dict]:
    return _data(
        _client(db).table(MATCHES).select("*").eq("own_variant_id", variant_id).execute()
    )


def matched_offer_ids(store_id: str, *, db: Any = None) -> set[str]:
    """The store's listings that are confirmed as one of our products."""
    rows = select_all(
        MATCHES,
        select="id,offer_id",
        filters=(
            ("store_id", [store_id]),
            ("state", ["accepted"]),
            ("confidence", offer_status.ACCEPTED_CONFIDENCE),
        ),
        db=db,
    )
    return {str(row.get("offer_id")) for row in rows if row.get("offer_id")}


def list_matches_for_store(store_id: str, *, db: Any = None) -> list[dict]:
    """The store's current match rows, with `evidence`.

    The evidence JSON is NOT droppable on this path, and that is a finding
    rather than an omission: `matching_service.persist_candidates` runs the rules
    over the store's whole current set to count how many own variants each offer
    reaches (`candidate_counts` -> `auto_rules._score` -> `evidence.name.score`),
    and retires stale pending rows from the same evidence. A read without it
    would silently change which pairs are confirmed, so it stays. What this does
    is name the columns instead of `select=*`, so the contract is explicit and
    any future column the matcher needs must be added here deliberately.
    """
    return select_all(
        MATCHES,
        select=MATCH_RULE_COLUMNS,
        filters=(("store_id", [store_id]),),
        db=db,
    )


def list_pending_matches(*, limit: int = 100, db: Any = None) -> list[dict]:
    return _data(
        _client(db)
        .table(MATCHES)
        .select("*")
        .eq("state", "pending")
        .order("created_at")
        .limit(limit)
        .execute()
    )


def set_match_decision(
    match_id: str,
    state: str,
    *,
    reviewer_id: str,
    note: str | None = None,
    confidence: str | None = None,
    db: Any = None,
) -> bool:
    payload = {
        "state": state,
        "reviewed_by": reviewer_id,
        "reviewed_at": _now_iso(),
        "review_note": note,
        "updated_at": _now_iso(),
    }
    if confidence is not None:
        payload["confidence"] = confidence
    rows = _data(
        _client(db)
        .table(MATCHES)
        .update(payload)
        .eq("id", match_id)
        .execute()
    )
    return bool(rows)


def record_review_decision(decision: dict, *, db: Any = None) -> dict:
    rows = _data(
        _client(db).table(REVIEW_DECISIONS).insert(dict(decision)).execute()
    )
    return rows[0] if rows else dict(decision)


def update_matches_batch(rows: list[dict], *, db: Any = None, chunk_size: int = MATCH_CHUNK_SIZE) -> int:
    """Update match rows by primary key, one chunk at a time.

    Only the columns present in each record are written. Nothing is deleted and
    no row outside the supplied ids is touched.
    """
    if not rows:
        return 0
    client = _client(db)
    written = 0
    for chunk in _chunks([dict(row) for row in rows], chunk_size):
        for row in chunk:
            match_id = row.pop("id", None)
            if not match_id:
                continue
            payload = {key: value for key, value in row.items() if value is not None}
            payload["updated_at"] = _now_iso()
            _with_retry(
                lambda match_id=match_id, payload=payload: _data(
                    client.table(MATCHES).update(payload).eq("id", match_id).execute()
                )
            )
            written += 1
    return written


def record_review_decisions_bulk(
    rows: list[dict], *, db: Any = None, chunk_size: int = BULK_CHUNK_SIZE
) -> dict[str, Any]:
    """Insert audit rows. Trade-off accepted: a crash mid-batch is retried on the
    next run because the corresponding match state is already stored.

    A system decision has no person behind it, but ``reviewer_id`` is NOT NULL,
    so the all-zero sentinel is stored and ``reviewer_kind='system'`` names what
    actually decided the row.
    """
    if not rows:
        return {"rows": [], "chunks": 0, "stopped": False}
    payload = []
    for row in rows:
        record = dict(row)
        if record.get("reviewer_id") is None:
            from product_intel.auto_rules import SYSTEM_REVIEWER_ID

            record["reviewer_id"] = SYSTEM_REVIEWER_ID
        payload.append(record)
    client = _client(db)
    written: list[dict] = []
    chunks = 0
    for chunk in _chunks(payload, chunk_size):
        written.extend(
            _data(
                _with_retry(
                    lambda chunk=chunk: client.table(REVIEW_DECISIONS).insert(chunk).execute()
                )
            )
        )
        chunks += 1
    return {"rows": written, "chunks": chunks, "stopped": False}


def list_brand_aliases(*, db: Any = None) -> list[dict]:
    return company_vocab.own_aliases(_data(_client(db).table(BRAND_ALIASES).select("*").execute()))


def list_exclusion_rules(*, active_only: bool = True, db: Any = None) -> list[dict]:
    query = _client(db).table(EXCLUSION_RULES).select("*")
    if active_only:
        query = query.eq("is_active", True)
    return company_vocab.own_rules(_data(query.execute()))


def upsert_brand_listing(record: dict, *, db: Any = None) -> dict:
    rows = _data(
        _client(db)
        .table(BRAND_LISTINGS)
        .upsert(dict(record), on_conflict="store_id,brand_key")
        .execute()
    )
    return rows[0] if rows else dict(record)


# ------------------------------------------------------------------ spend ----


def upsert_read_urls(
    records: list[dict],
    *,
    db: Any = None,
    chunk_size: int = BULK_CHUNK_SIZE,
) -> dict[str, Any]:
    """Remember URLs that were read and yielded no product."""
    if not records:
        return {"rows": [], "chunks": 0, "stopped": False}
    return bulk_upsert(
        READ_URLS,
        records,
        on_conflict="store_id,source_url",
        db=db,
        chunk_size=chunk_size,
    )


def list_read_urls(store_id: str, *, db: Any = None) -> list[dict]:
    return select_all(READ_URLS, filters=(("store_id", [store_id]),), db=db)


def get_priority_brands(*, db: Any = None) -> list[str]:
    """The editable priority brand list from public.settings.

    Falls back to the built-in list when the key is missing, so a fresh
    environment still renders Brand Presence before anyone edits the setting.
    """
    rows = _data(
        _client(db).table("settings").select("value").eq("key", PRIORITY_BRANDS_KEY).limit(1).execute()
    )
    def fallback() -> list[str]:
        if company_vocab.other_company():
            return [key for key, _label in company_vocab.company_brands()]
        return list(DEFAULT_PRIORITY_BRANDS)

    if not rows:
        return fallback()
    value = rows[0].get("value")
    if isinstance(value, dict):
        value = value.get("brands")
    if not isinstance(value, list):
        return fallback()
    return [str(item).strip() for item in value if str(item).strip()]


def set_priority_brands(brands: list[str], *, db: Any = None) -> list[str]:
    """Replace the priority brand list. Only this Product Intel key is written."""
    cleaned = [str(item).strip() for item in brands if str(item).strip()]
    now = _now_iso()
    _data(
        _client(db)
        .table("settings")
        .upsert(
            {
                "key": PRIORITY_BRANDS_KEY,
                "value": {"brands": cleaned},
                "description": "Product Intel priority brands shown by default in Brand Presence",
                "updated_at": now,
            },
            on_conflict="key",
        )
        .execute()
    )
    return cleaned


def get_data_epoch(*, db: Any = None) -> int:
    rows = _data(
        _client(db).table(DATA_EPOCH).select("epoch").eq("id", 1).limit(1).execute()
    )
    try:
        return int(rows[0].get("epoch") or 1) if rows else 1
    except (TypeError, ValueError):
        return 1


def bump_data_epoch(reason: str, *, db: Any = None) -> int:
    """Increment the shared epoch so a snapshot cannot stay stale after a write.

    Never raises: a failed bump must not fail the scan or the cleanup that
    already happened. It is logged by the caller where that matters.
    """
    current = get_data_epoch(db=db)
    now = _now_iso()
    rows = _data(
        _client(db)
        .table(DATA_EPOCH)
        .update(
            {
                "epoch": current + 1,
                "reason": str(reason)[:200],
                "bumped_at": now,
                "updated_at": now,
            }
        )
        .eq("id", 1)
        .execute()
    )
    return int(rows[0]["epoch"]) if rows else current + 1


def record_spend(entry: dict, *, db: Any = None) -> dict:
    rows = _data(_client(db).table(SPEND_LEDGER).insert(dict(entry)).execute())
    return rows[0] if rows else dict(entry)


def spend_since(since_iso: str, *, db: Any = None) -> float:
    rows = _data(
        _client(db)
        .table(SPEND_LEDGER)
        .select("actual_usd,estimated_usd,status")
        .gte("created_at", since_iso)
        .execute()
    )
    total = 0.0
    for row in rows:
        value = row.get("actual_usd")
        if value is None:
            value = row.get("estimated_usd")
        try:
            total += float(value or 0)
        except (TypeError, ValueError):
            continue
    return total


# ---------------------------------------------------------- "Check price" -------

CHECKS = "product_intel_checks"
CLAIM_CHECK_RPC = "claim_next_product_intel_check"


def get_check(check_id: str, *, db: Any = None) -> dict | None:
    rows = _data(_client(db).table(CHECKS).select("*").eq("id", check_id).limit(1).execute())
    return rows[0] if rows else None


def claim_next_check(worker_id: str, *, db: Any = None) -> dict | None:
    rows = _data(_client(db).rpc(CLAIM_CHECK_RPC, {"p_worker_id": worker_id}).execute())
    return rows[0] if rows else None


def update_check(check_id: str, fields: dict, *, db: Any = None) -> None:
    now = _now_iso()
    _client(db).table(CHECKS).update(
        {"heartbeat_at": now, **fields, "updated_at": now}
    ).eq("id", check_id).execute()


def close_stale_checks(cutoff_iso: str, *, db: Any = None) -> None:
    """A running check whose worker went away must not block its product."""
    now = _now_iso()
    _client(db).table(CHECKS).update(
        {
            "status": "failed",
            "error_message": "the worker stopped before the check finished",
            "finished_at": now,
            "updated_at": now,
        }
    ).eq("status", "running").lt("heartbeat_at", cutoff_iso).execute()


SEARCHES = "product_intel_searches"
SUGGESTIONS = "product_intel_suggestions"
CLAIM_SEARCH_RPC = "claim_next_product_intel_search"


def claim_next_search(worker_id: str, *, db: Any = None) -> dict | None:
    rows = _data(_client(db).rpc(CLAIM_SEARCH_RPC, {"p_worker_id": worker_id}).execute())
    return rows[0] if rows else None


def searched_product_ids(*, db: Any = None) -> set[str]:
    """Own products that have ever had a "Search stores" job, in any state."""
    rows = select_all(SEARCHES, select="own_product_id", db=db)
    return {str(row["own_product_id"]) for row in rows}


def create_searches(records: list[dict], *, db: Any = None) -> int:
    """Queue search jobs. A product that already has an active job is skipped (the unique
    index), so a re-run never duplicates work. Returns how many were queued."""
    queued = 0
    for chunk in _chunks(records, 100):
        try:
            _data(_client(db).table(SEARCHES).insert(chunk).execute())
            queued += len(chunk)
        except Exception as exc:  # noqa: BLE001 - one duplicate must not drop the batch
            if not is_duplicate_error(exc):
                raise
            for record in chunk:
                try:
                    _data(_client(db).table(SEARCHES).insert(record).execute())
                    queued += 1
                except Exception as single:  # noqa: BLE001
                    if not is_duplicate_error(single):
                        raise
    return queued


def update_search(search_id: str, fields: dict, *, db: Any = None) -> None:
    now = _now_iso()
    _client(db).table(SEARCHES).update(
        {"heartbeat_at": now, **fields, "updated_at": now}
    ).eq("id", search_id).execute()


def close_stale_searches(cutoff_iso: str, *, db: Any = None) -> None:
    now = _now_iso()
    _client(db).table(SEARCHES).update(
        {
            "status": "failed",
            "error_message": "the worker stopped before the search finished",
            "finished_at": now,
            "updated_at": now,
        }
    ).eq("status", "running").lt("heartbeat_at", cutoff_iso).execute()


def upsert_suggestions(records: list[dict], *, db: Any = None) -> None:
    if records:
        _client(db).table(SUGGESTIONS).upsert(
            records, on_conflict="own_variant_id,store_id,external_product_id,variant_key"
        ).execute()


def update_row(table: str, row_id: str, fields: dict, *, db: Any = None) -> None:
    """Partial update of one row: only the named columns change."""
    _client(db).table(table).update(dict(fields)).eq("id", row_id).execute()
