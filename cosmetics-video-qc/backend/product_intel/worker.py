"""Separate Product Intel worker.

Deliberately independent of backend/worker/runner.py: it claims only
product_intel_scan_jobs through claim_next_product_intel_job, so the existing
worker can never see or be delayed by a 40-90 minute Product Intel store scan.

Run with:  python -m product_intel.worker [--once]
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import signal
import socket
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable
from urllib.parse import urlsplit

from db.client import get_db
from product_intel import page_fallback
from product_intel import company_vocab
from product_intel import offer_status
from product_intel import store_scope
from product_intel import (
    apify_fallback,
    brightdata_fallback,
    events,
    feed_checkpoints,
    matching_service,
    queue,
)
from product_intel import repository as repo
from product_intel import store_sync
from product_intel.extract import shopify, woocommerce
from product_intel.extract.custom import registry as custom_registry
from product_intel.host_cooldowns import DbHostCooldownStore
from product_intel.models import ExtractionResult, StoreConfig
from product_intel.known_brands import brand_from_title, build_known_brands
from product_intel.normalise import brand_key
from product_intel.polite_http import PoliteHttp
from worker.idle_backoff import IdlePollBackoff

logger = logging.getLogger("product_intel.worker")

HEARTBEAT_KEY = "__system_product_intel_worker_heartbeat"
SHUTDOWN = threading.Event()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _int_env(name: str, default: int) -> int:
    value = os.getenv(name)
    if value is None or not str(value).strip():
        return default
    try:
        return int(float(value))
    except ValueError:
        return default


# How long before the job's hard deadline (which kills the process) writes stop.
WRITE_STOP_MARGIN_SEC = 120


class JobControl:
    def __init__(self, job: dict[str, Any], scan: dict[str, Any], *, db: Any, check_every: float = 10.0):
        self.job = job
        self.scan = scan
        self.db = db
        self.check_every = check_every
        self.started = time.monotonic()
        self.last_check = 0.0
        self.cancelled = False
        self.scan_stopped = False
        self.reason: str | None = None
        self.soft_deadline = int(job.get("soft_deadline_sec") or 3600)
        hard = int(job.get("hard_deadline_sec") or 0)
        if hard <= self.soft_deadline:
            hard = self.soft_deadline + 600
        # The soft deadline ends the reading. Saving what was read may continue
        # until shortly before the hard deadline.
        self.write_deadline = max(self.soft_deadline, hard - WRITE_STOP_MARGIN_SEC)

    def _refresh(self) -> None:
        now = time.monotonic()
        if now - self.last_check < self.check_every:
            return
        self.last_check = now
        try:
            current = repo.get_scan_job(str(self.job.get("id")), db=self.db)
            if current:
                self.cancelled = bool(current.get("cancel_requested")) or str(
                    current.get("status")
                ) not in ("queued", "running")
            scan = repo.get_scan(str(self.job.get("scan_id")), db=self.db)
            if scan:
                self.scan_stopped = bool(scan.get("stop_requested_at"))
        except Exception:  # noqa: BLE001 - keep the last known state
            logger.warning("could not refresh Product Intel job control", exc_info=True)

    def remaining_sec(self) -> float:
        """Seconds left before the job's soft deadline (never negative)."""
        return max(0.0, float(self.soft_deadline) - (time.monotonic() - self.started))

    def should_stop(self) -> bool:
        if SHUTDOWN.is_set():
            self.reason = "shutdown"
            return True
        self._refresh()
        if self.cancelled:
            self.reason = "cancelled"
            return True
        if self.scan_stopped:
            self.reason = "scan_stopped"
            return True
        if time.monotonic() - self.started >= self.soft_deadline:
            self.reason = "deadline"
            return True
        return False

    def should_abort_write(self) -> bool:
        """Shutdown or the write deadline; a user Stop never cancels the write.

        The rows of a page are already in memory when persistence starts. A
        Stop or the soft deadline ends the reading, and must not drop them. A
        shutdown, or being close to the hard deadline, is different: the
        process is going away, and the cursor rollback plus the Complete-time
        coverage check handle whatever the interruption leaves behind.
        """
        if SHUTDOWN.is_set():
            self.reason = "shutdown"
            return True
        if time.monotonic() - self.started >= self.write_deadline:
            self.reason = "deadline"
            return True
        return False


class ProductIntelHeartbeat:
    def __init__(self, db: Any, worker_id: str, *, interval_sec: float = 30.0):
        self.db = db
        self.worker_id = worker_id
        self.interval_sec = interval_sec
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def beat(self, job: dict[str, Any] | None = None) -> None:
        payload = {
            "worker_id": self.worker_id,
            "pid": os.getpid(),
            "at": _now(),
        }
        if job:
            payload["job_id"] = job.get("id")
            payload["scan_id"] = job.get("scan_id")
            payload["store_id"] = job.get("store_id")
        try:
            self.db.table("settings").upsert(
                {"key": HEARTBEAT_KEY, "value": payload},
                on_conflict="key",
            ).execute()
        except Exception:  # noqa: BLE001 - never fail a scan on a heartbeat write
            logger.warning("could not write Product Intel heartbeat", exc_info=True)

    def _run(self) -> None:
        while not self._stop.wait(self.interval_sec):
            self.beat()

    def start(self) -> None:
        self.beat()
        self._thread = threading.Thread(target=self._run, name="product-intel-heartbeat", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=5)
        try:
            rows = repo._data(  # noqa: SLF001 - conditional cleanup of our own key
                self.db.table("settings").select("value").eq("key", HEARTBEAT_KEY).limit(1).execute()
            )
            if rows:
                value = rows[0].get("value") or {}
                if value.get("worker_id") == self.worker_id:
                    self.db.table("settings").delete().eq("key", HEARTBEAT_KEY).execute()
        except Exception:  # noqa: BLE001 - a stale heartbeat row is harmless
            logger.warning(
                "could not remove the Product Intel heartbeat row on exit", exc_info=True
            )


def _brand_allowlist(db: Any) -> set[str]:
    keys = {
        brand_key(row.get("brand_key") or row.get("brand_raw") or row.get("vendor"))
        for row in repo.list_own_variants(db=db)
    }
    return {key for key in keys if key}


def _custom_urls_for_scope(store: StoreConfig, client: PoliteHttp) -> list[str]:
    """Every product-detail URL the store's sitemap lists, in sitemap order."""
    from product_intel.extract.custom.base import collect_sitemap_urls
    from product_intel.sitemap import filter_sitemap_urls, rules_for_store

    rules = rules_for_store(store)
    if rules is None:
        return []
    urls, _stats, _errors, _blocked = collect_sitemap_urls(client, store.base_url)
    kept, _removed, _total = filter_sitemap_urls(urls, rules)
    return kept


def read_missing_pages(
    client: PoliteHttp,
    store: StoreConfig,
    module: Any,
    *,
    db: Any,
    scan_id: str,
    stop_requested: Any = None,
) -> ExtractionResult:
    """Repair a Partial custom scan by fetching only the URLs it never read.

    Known URLs come from the offers already stored for the store; a URL with a
    stored offer was read, so a sitemap URL without one is missing. Only those
    are fetched, then merged with the stored offers into one result.
    """
    from product_intel.extract.custom.base import _read_product_urls  # noqa: PLC2701
    from product_intel.sitemap import rules_for_store

    rules = rules_for_store(store)
    if rules is None:
        raise RuntimeError(f"no sitemap rules for {store.domain}")
    sitemap_urls = _custom_urls_for_scope(store, client)
    stored = repo.list_offers_for_store(str(store.id), db=db)
    read_urls = {str(offer.get("source_url") or "") for offer in stored}
    # URLs known to be read with no product (retired pages) count as read.
    read_urls.update(
        str(row.get("source_url") or "")
        for row in repo.list_read_urls(str(store.id), db=db)
    )
    missing = [url for url in sitemap_urls if url not in read_urls]

    result = _read_product_urls(
        client,
        store,
        missing,
        module.PARSER,
        scope="full_catalogue",
        stop_requested=stop_requested,
    )
    result.notes.insert(
        0,
        f"repair: {len(missing)} of {len(sitemap_urls)} URLs missing, "
        f"{result.pages_attempted} fetched",
    )
    # Merge the repaired pages with the offers the earlier scan already stored.
    existing = [
        {
            "store_domain": store.domain,
            "external_product_id": offer.get("external_product_id"),
            "external_variant_id": offer.get("external_variant_id"),
            "variant_key": offer.get("variant_key"),
            "handle": offer.get("handle"),
            "title": offer.get("title"),
            "brand_raw": offer.get("brand_raw"),
            "brand_key": offer.get("brand_key"),
            "product_type": offer.get("product_type"),
            "barcode_raw": offer.get("barcode_raw"),
            "gtin": offer.get("gtin"),
            "manufacturer_code": offer.get("manufacturer_code"),
            "variant_text": offer.get("variant_text"),
            "size_text": offer.get("size_text"),
            "size_value": offer.get("size_value"),
            "size_unit": offer.get("size_unit"),
            "country_edition": offer.get("country_edition"),
            "source_url": offer.get("source_url"),
            "regular_price_text": offer.get("regular_price_text"),
            "sale_price_text": offer.get("sale_price_text"),
            "original_price_text": offer.get("original_price_text"),
            "currency": offer.get("currency"),
            "price_lkr": offer.get("price_lkr"),
            "compare_at_lkr": offer.get("compare_at_lkr"),
            "effective_price_lkr": offer.get("effective_price_lkr"),
            "stock_state": offer.get("stock_state"),
            "stock_source": offer.get("stock_source"),
            "extraction_route": offer.get("extraction_route"),
            "image_url": offer.get("image_url"),
            "observed_at": offer.get("observed_at"),
            **{key: offer.get(key) for key in CARRIED_COLUMNS},
            "carried": True,
        }
        for offer in stored
    ]
    merged = {str(row.get("source_url") or ""): row for row in existing}
    for row in result.offers:
        merged[str(row.get("source_url") or "")] = row
    result.offers = list(merged.values())
    result.records_read = len(result.offers)

    total_expected = len(sitemap_urls)
    # A URL is read if it now has an offer OR the repair fetched it and found no
    # product. Watsans has 172 retired pages that return 200 and no product, so
    # counting offers alone would never let the store reach Complete.
    empty_reads = {
        url for url in result.read_urls if url in missing and url not in merged
    }
    if empty_reads:
        repo.upsert_read_urls(
            [
                {
                    "store_id": str(store.id),
                    "source_url": url,
                    "scan_id": scan_id or None,
                    "scan_scope": "full_catalogue",
                    "outcome": "no_product",
                }
                for url in sorted(empty_reads)
            ],
            db=db,
        )
    recovered = len(merged) + len(empty_reads) - len(stored)
    read_now = len(set(sitemap_urls) & (read_urls | merged.keys() | empty_reads))
    result.notes.append(
        f"covered {read_now}/{total_expected} sitemap URLs "
        f"({recovered} recovered this pass)"
    )
    result.expected_records = total_expected
    result.price_pages = read_now
    result.pages_read = read_now
    result.status = "complete" if read_now >= total_expected else "partial"
    if result.status == "complete":
        result.notes.append(
            f"complete after repair: {read_now}/{total_expected} URLs read "
            f"({len(merged)} with a product, {len(empty_reads)} with none)"
        )
    result.price_parse_rate = round(
        (result.price_pages * 100.0 / result.pages_read) if result.pages_read else 0.0,
        2,
    )
    return result


def _assembled_record_count(
    *,
    store_row: dict[str, Any],
    previous_scan_ids: Iterable[str],
    current_rows: Iterable[dict[str, Any]],
    db: Any,
) -> int:
    """How many records this catalogue holds once earlier attempts count in.

    A resumed Complete run read only the pages it got to itself. The products of
    the pages read before the block are already stored under earlier scan ids,
    so the assembled total is the union of both sets, deduped on the same
    natural key the upserts use — store-side drift can hand a product back
    twice across attempts.

    This is the number the scan row must record: the current run's pages alone
    would look like a catalogue that shrank by everything read before the block,
    and the next scan would measure its 3% drift against that undercount.
    """
    store_id = str(store_row.get("id") or "")
    previous_ids = [str(value) for value in previous_scan_ids if value]
    if bool(store_row.get("is_own")):
        # Own variants are the records a feed read produces; their scan_id is
        # stamped by _own_variant_db_record on every upsert.
        previous = (
            repo.select_all(
                repo.OWN_VARIANTS,
                select="external_variant_id",
                filters=(("scan_id", previous_ids),),
                db=db,
            )
            if previous_ids
            else []
        )
        keys = {str(row.get("external_variant_id") or "") for row in previous}
        keys.update(str(row.get("external_variant_id") or "") for row in current_rows)
        keys.discard("")
        return len(keys)

    previous = repo.offers_for_scans(store_id, previous_ids, db=db) if previous_ids else []
    keys = {
        (str(row.get("external_product_id") or ""), str(row.get("variant_key") or ""))
        for row in previous
    }
    keys.update(
        (str(row.get("external_product_id") or ""), str(row.get("variant_key") or ""))
        for row in current_rows
    )
    keys.discard(("", ""))
    return len(keys)


def _flag_assembly_drift(
    result: ExtractionResult,
    *,
    store_row: dict[str, Any],
    db: Any,
    records: int | None = None,
) -> None:
    """Downgrade a complete assembly whose count moved by more than 3%.

    A catalogue assembled over several runs is Complete when pagination ended,
    but it is still a snapshot taken at several moments. When its count differs
    from the last Complete full scan by more than 3%, report Partial and say so:
    the checkpoint stays cleared either way, because the read itself finished.

    ``records`` is the assembled total. Passing it explicitly matters on a
    resume: ``result.records_read`` only counts the pages this run read.

    With no previous Complete full scan there is nothing to compare against, so
    the rule is skipped rather than guessed at.
    """
    store_id = str(store_row.get("id") or "")
    if not store_id:
        return
    try:
        previous = repo.last_complete_full_scan(store_id, db=db)
    except Exception:  # noqa: BLE001 - the drift check must never fail a scan
        logger.warning("could not read the last complete scan for drift", exc_info=True)
        return
    previous_count = _expected_value(previous, "records_read")
    if not previous_count:
        return
    records = int(result.records_read or 0) if records is None else max(0, int(records))
    drift = abs(records - previous_count) * 100.0 / previous_count
    if drift <= 3.0:
        return
    result.status = "partial"
    result.notes.append(
        "assembled across runs; count differs from the last complete scan "
        f"({records} vs {previous_count}, {drift:.1f}%)"
    )


def _deferred_for_cooldown(
    *,
    store: StoreConfig,
    scope: str,
    host: str,
    seconds: float,
) -> ExtractionResult:
    """Blocked at scan start, with a retry time, without spending a request.

    This is deliberately NOT a Bright Data trigger: the window was opened by an
    earlier scan and is still running, so nothing may be sent to either host.
    The worker does not sleep on it either — the store row carries the retry
    time and the cursor is left exactly where the last attempt put it.
    """
    result = ExtractionResult(
        store_domain=store.domain,
        route=store.extraction_route,
        scope=scope,
    )
    result.status = "blocked"
    result.http_status = 429
    result.error_class = "http_429_cooldown"
    result.add_error(
        "http_429_cooldown",
        f"host is inside a 429 cooldown of {seconds:g}s",
    )
    result.notes.append(f"deferred: host cooldown {seconds:g}s remaining")
    result.rate_limit = {
        "host": host,
        "retry_after_sec": float(seconds),
        "retry_at": (
            datetime.now(timezone.utc) + timedelta(seconds=float(seconds))
        ).isoformat(),
        "pages_read": 0,
        "deferred": True,
    }
    return result


def dispatch_extraction(
    job: dict[str, Any],
    scan: dict[str, Any],
    store_row: dict[str, Any],
    *,
    control: JobControl,
    db: Any,
    progress: Any = None,
) -> ExtractionResult:
    store = StoreConfig.from_row(store_row)
    client = PoliteHttp(
        stop_check=control.should_stop,
        wait_tick=progress.wait_tick if progress else None,
        request_tick=progress.request_tick if progress else None,
        # The 429 window lives in the database, not in this process: a scan that
        # starts after a rate-limited one must still see it, including across a
        # Fly Machine restart.
        host_cooldowns=DbHostCooldownStore(db),
    )
    # Off unless this deployment turned it on; otherwise this is the same client.
    client = page_fallback.wrap(
        client,
        store,
        scan_id=str(job.get("scan_id") or "") or None,
        db=db,
        stop_check=control.should_stop,
        deadline_remaining=getattr(control, "remaining_sec", None),
        page_tick=getattr(progress, "page_tick", None),
    )
    stop = control.should_stop
    scope = str(job.get("scope") or "full_catalogue")
    route = store.extraction_route
    started = time.monotonic()
    fetch_cpu_start = time.process_time()
    fallback = None
    try:
        if route.startswith("shopify_feed"):
            country = "LK" if store.is_own or route.endswith("country_lk") else None
            feed_pass = feed_checkpoints.feed_pass_for(is_own=store.is_own, route=route)
            feed_host = urlsplit(shopify._feed_base(store)).netloc.lower()  # noqa: SLF001
            # A blocked attempt leaves a cursor on the page it was refused on, so
            # the next scan resumes there instead of paying for pages 1..N-1
            # again. Nothing else changes: pacing, the retry cap and the host
            # cooldown below still decide when a request may go out.
            stored = feed_checkpoints.load(
                store.id,
                feed_pass=feed_pass,
                page_size=shopify.FEED_LIMIT,
                feed_host=feed_host,
                db=db,
            )
            resume_from = stored.next_page if stored else 1
            contributing = list(stored.contributing_scan_ids) if stored else []
            scan_id_for_cursor = str(job.get("scan_id") or "")
            if scan_id_for_cursor and scan_id_for_cursor not in contributing:
                contributing.append(scan_id_for_cursor)
            # The worker hands handle_result the assembled run list through the
            # scan row, so event/matching assembly can treat every contributing
            # run's rows as part of this catalogue.
            scan["contributing_scan_ids"] = list(contributing)
            # A resumed pass has already saved these pages in earlier attempts.
            # The checkpoint counts the whole pass, not the current attempt:
            # otherwise the popup would promise "2 pages saved" on page 5.
            base_pages_read = stored.pages_read_total if stored else 0
            base_products_read = stored.products_read_total if stored else 0
            previous_429_at = stored.last_429_at if stored else None
            pages_before_last_429 = stored.pages_read_before_last_429 if stored else None

            def _save_cursor(info: dict[str, Any]) -> None:
                refused = bool(info.get("refused"))
                pages_this_run = max(0, int(info.get("pages_read") or 0))
                feed_checkpoints.save(
                    store.id,
                    feed_pass=feed_pass,
                    next_page=int(info.get("next_page") or 1),
                    pages_read_total=base_pages_read + pages_this_run,
                    products_read_total=(
                        base_products_read + max(0, int(info.get("products_read") or 0))
                    ),
                    contributing_scan_ids=contributing,
                    page_size=shopify.FEED_LIMIT,
                    feed_host=feed_host,
                    # A successful page must not erase what the last 429 taught
                    # us: the field describes the last refusal for this pass.
                    pages_read_before_last_429=(
                        base_pages_read + pages_this_run
                        if refused
                        else pages_before_last_429
                    ),
                    last_429_at=(
                        datetime.now(timezone.utc) if refused else previous_429_at
                    ),
                    db=db,
                )

            # The fallback decision is per store. Off, not allowlisted or missing
            # credentials all mean "direct only, exactly as before".
            plan = brightdata_fallback.plan(
                store_id=store.id,
                feed_pass=feed_pass,
                host=feed_host,
                client=client,
                db=db,
                is_own=store.is_own,
            )
            if plan.defer_sec is not None:
                # A cooldown an EARLIER scan opened is still running. Nothing is
                # sent to either host and the worker does not sleep: the store
                # ends Blocked with its retry time, cursor untouched. The marker
                # decides what the next scan (after expiry) starts on.
                result = _deferred_for_cooldown(
                    store=store,
                    scope=scope,
                    host=feed_host,
                    seconds=plan.defer_sec,
                )
            else:
                if plan.configured:
                    fallback = brightdata_fallback.BrightDataTransport(
                        store_id=store.id,
                        scan_id=scan_id_for_cursor or None,
                        db=db,
                        stop_check=stop,
                        # A 202 snapshot poll is bounded by the job's own soft
                        # deadline (written by runner.product_intel_job_deadlines),
                        # with a margin left for the cursor write and Partial close.
                        deadline_remaining=control.remaining_sec,
                        is_own=store.is_own,
                    )
                    if plan.start_with_brightdata:
                        # Direct was blocked (or the fallback used) within the
                        # configured window: do not spend another 429 on it.
                        fallback.activate(brightdata_fallback.TRIGGER_RECENT_BLOCK)
                result = shopify.read_feed(
                    client,
                    store,
                    scope=scope,
                    country=country,
                    stop_requested=stop,
                    start_page=resume_from,
                    checkpoint=_save_cursor,
                    fallback=fallback,
                    fresh_start=stored is None,
                )
                result.checkpoint_resume_from = resume_from
                pre_run_contributing = [
                    value for value in contributing if value != scan_id_for_cursor
                ]

                def _rollback_cursor() -> bool:
                    """Put the cursor back on the first page this run did not save.

                    Restores the pre-run totals and contributing ids too, so the
                    unsaved pages are not credited to a run that lost them.
                    """
                    ok = feed_checkpoints.save(
                        store.id,
                        feed_pass=feed_pass,
                        next_page=resume_from,
                        pages_read_total=base_pages_read,
                        products_read_total=base_products_read,
                        contributing_scan_ids=pre_run_contributing,
                        page_size=shopify.FEED_LIMIT,
                        feed_host=feed_host,
                        last_429_at=previous_429_at,
                        pages_read_before_last_429=pages_before_last_429,
                        db=db,
                    )
                    if not ok:
                        # The Complete-time coverage check is the backstop: the
                        # cursor stays ahead, and the next Complete will see the
                        # missing products and reset to page 1.
                        logger.error(
                            "could not roll back the feed cursor for %s/%s; "
                            "the coverage check will catch it",
                            store.domain,
                            feed_pass,
                        )
                    return ok

                result.checkpoint_rollback = _rollback_cursor
                # Only a naturally finished catalogue clears the cursor. A block,
                # a stop or an error leaves it exactly where it is.
                if result.status == "complete":
                    # Verify the stored rows before claiming the catalogue is
                    # whole. The cursor's products_read_total is what the pass
                    # says it read; the stored DISTINCT product ids (earlier
                    # contributing runs + this run's rows) are what exists.
                    gap = False
                    if stored is not None:
                        cursor_row = (
                            repo.get_feed_checkpoint(store.id, feed_pass, db=db) or {}
                        )
                        expected = int(cursor_row.get("products_read_total") or 0)
                        if expected > 0:
                            try:
                                previous_products = repo.stored_product_ids_for_scans(
                                    store.id,
                                    pre_run_contributing,
                                    is_own=store.is_own,
                                    db=db,
                                )
                            except Exception:  # noqa: BLE001 - an unreadable check cannot pass
                                logger.warning(
                                    "could not verify the stored catalogue for %s",
                                    store_row.get("domain"),
                                    exc_info=True,
                                )
                                previous_products = set()
                            if store.is_own:
                                current_products = {
                                    str(row.get("external_product_id") or "")
                                    for row in result.own_products
                                }
                            else:
                                current_products = {
                                    str(row.get("external_product_id") or "")
                                    for row in result.offers
                                }
                            actual = len(
                                (previous_products | current_products) - {""}
                            )
                            # Distinct ids, never a raw row sum. The 1% slack is
                            # for a product that moved across a page boundary and
                            # was legitimately counted by two runs.
                            gap = actual < expected * 0.99
                    if gap:
                        result.status = "partial"
                        result.error_class = "incomplete_catalogue"
                        result.notes.insert(
                            0, "earlier pages were not saved; re-reading from page 1"
                        )
                        reset = feed_checkpoints.save(
                            store.id,
                            feed_pass=feed_pass,
                            next_page=1,
                            pages_read_total=0,
                            products_read_total=0,
                            contributing_scan_ids=[],
                            page_size=shopify.FEED_LIMIT,
                            feed_host=feed_host,
                            last_429_at=previous_429_at,
                            pages_read_before_last_429=pages_before_last_429,
                            db=db,
                        )
                        if not reset:
                            logger.error(
                                "could not reset the feed cursor after a coverage gap "
                                "for %s/%s",
                                store.domain,
                                feed_pass,
                            )
                    else:
                        # The finishing run read only its own pages; the catalogue
                        # is every page of every contributing run. Record that
                        # assembled total, or the scan row (and the next scan's 3%
                        # baseline) would describe a store that shrank by
                        # everything read before the block. This rule is
                        # transport-blind: an assembly that contains Bright Data
                        # pages is measured exactly the same.
                        try:
                            assembled = _assembled_record_count(
                                store_row=store_row,
                                previous_scan_ids=pre_run_contributing,
                                current_rows=result.offers,
                                db=db,
                            )
                        except Exception:  # noqa: BLE001 - counting must never fail a scan
                            logger.warning(
                                "could not count the assembled catalogue for %s",
                                store_row.get("domain"),
                                exc_info=True,
                            )
                            assembled = int(result.records_read or 0)
                        result.records_read = assembled
                        feed_checkpoints.clear(store.id, feed_pass=feed_pass, db=db)
                        _flag_assembly_drift(
                            result, store_row=store_row, db=db, records=assembled
                        )
                elif stored is not None:
                    result.notes.insert(
                        0,
                        f"resumed from page {resume_from} "
                        f"({stored.pages_read_total} pages saved)",
                    )
            if fallback is not None and result.retrieval.get("credits_reserved"):
                # Honest and short: how many pages, what they cost, what is left.
                summary = result.retrieval
                by_method = summary.get("pages_by_method") or {}
                bd_pages = int(by_method.get(brightdata_fallback.METHOD_BRIGHTDATA) or 0)
                direct_pages = int(by_method.get(brightdata_fallback.METHOD_DIRECT) or 0)
                cap = "; page cap reached" if summary.get("page_cap_reached") else ""
                result.notes.append(
                    f"retrieved via Bright Data fallback: {bd_pages} pages "
                    f"({direct_pages} direct), {summary.get('credits_reserved')} credits, "
                    f"{summary.get('budget_remaining')} of "
                    f"{summary.get('monthly_ceiling')} left{cap}"
                )
        elif route.startswith("woo"):
            result = woocommerce.read_store(client, store, scope=scope, stop_requested=stop)
        elif route.startswith("custom"):
            # The three original stores keep their modules; any other custom store
            # (added from Settings) uses the generic reader and its own URL prefix.
            module = custom_registry.module_for(store.domain)
            if str(job.get("mode") or "") == "tracked":
                urls = queue.tracked_urls_for_store(str(store.id), db=db)
                result = module.read_tracked(client, store, urls, stop_requested=stop)
            elif (job.get("details") or {}).get("repair"):
                # "Fetch missing pages": read only the URLs the latest Partial
                # scan did not read, then merge them with what it did read.
                result = read_missing_pages(
                    client,
                    store,
                    module,
                    db=db,
                    scan_id=str(job.get("scan_id") or ""),
                    stop_requested=stop,
                )
            else:
                allow = _brand_allowlist(db) if scope == "brand_scoped" else None
                result = module.read(
                    client,
                    store,
                    scope=scope,
                    brand_allowlist=allow,
                    stop_requested=stop,
                )
        else:
            raise RuntimeError(f"no extractor for route {route}")
    finally:
        result_request_count = getattr(client, "requests_made", 0)
        client.close()
        if fallback is not None:
            fallback.close()
    # The scan row's request count is the truth about requests made, whichever
    # transport made them.
    page_fallback.annotate(client, result)
    result.request_count = result_request_count + (
        fallback.requests_made if fallback is not None else 0
    )
    if client.rate_limit_events:
        result.rate_limit = dict(client.rate_limit_events[-1])
    result.duration_sec = int(time.monotonic() - started)
    timings = result.timings
    timings["fetch_sec"] = round(time.monotonic() - started, 3)
    timings["fetch_cpu_sec"] = round(time.process_time() - fetch_cpu_start, 3)
    timings["request_count"] = result_request_count
    timings["records"] = result.records_read
    if result.status in ("blocked", "failed") and store.apify_fallback_enabled:
        decision = apify_fallback.request_paid_call(
            scan_id=str(job.get("scan_id") or "") or None,
            store_id=store.id or None,
            estimated_usd=0.05,
            db=db,
        )
        if not decision["allowed"]:
            result.add_error(
                "apify_cap",
                "Paid fallback refused: " + str((decision.get("ledger") or {}).get("reason")),
            )
    if control.should_stop() and result.status not in ("blocked", "failed", "partial"):
        result.status = "partial"
        result.add_error(control.reason or "stopped", "Product Intel job stopped")
    return result


def _resolve_brand(
    row: dict[str, Any],
    known_brands: list[tuple[str, str, str]] | None = None,
) -> str | None:
    """The brand key for an offer or own row, deriving it from the title when the
    feed's brand field is empty or is the store's own name (CHECKPOINT 11B 0.2).

    The raw field is tried first. When it resolves to nothing (an empty field, a
    store name, a quantity), the title is matched against the known-brand list,
    longest form first, so a blind store still produces matchable brands.
    """
    direct = brand_key(row.get("brand_raw") or row.get("brand_key"))
    if direct:
        if known_brands and company_vocab.other_company():
            # A store with no brand field gives the first word of the title, so
            # "Nature's Way Fish Oil" arrives as "natures". Complete it to the known brand.
            found = brand_from_title(row.get("title"), known_brands)
            if found and found[0] != direct and str(found[0]).startswith(direct):
                return found[0]
        return direct
    if known_brands:
        found = brand_from_title(row.get("title"), known_brands)
        if found:
            return found[0]
    # Fall back to whatever was stored so nothing is lost when the title does not
    # contain a known brand.
    return row.get("brand_key") or None


def _offer_db_record(
    *,
    store_id: str,
    scan: dict[str, Any],
    row: dict[str, Any],
    observed_at: str,
    first_seen_scan_id: str | None,
    known_brands: list[tuple[str, str, str]] | None = None,
    previous: dict[str, Any] | None = None,
) -> dict[str, Any]:
    record = {
        "store_id": store_id,
        "external_product_id": str(row.get("external_product_id") or ""),
        "external_variant_id": row.get("external_variant_id") or None,
        "variant_key": str(row.get("variant_key") or ""),
        "handle": row.get("handle"),
        "title": str(row.get("title") or ""),
        "brand_key": _resolve_brand(row, known_brands),
        "brand_raw": row.get("brand_raw"),
        "product_type": row.get("product_type"),
        "barcode_raw": row.get("barcode_raw"),
        "gtin": row.get("gtin"),
        "manufacturer_code": row.get("manufacturer_code"),
        "variant_text": row.get("variant_text"),
        "size_text": row.get("size_text"),
        "size_value": row.get("size_value"),
        "size_unit": row.get("size_unit"),
        "country_edition": row.get("country_edition"),
        "source_url": row.get("source_url"),
        # The extractors already read the image URL; until CHECKPOINT 11C it was
        # dropped here, which is why no offer carried an image. The URL is stored
        # as a string and never fetched by the server.
        "image_url": row.get("image_url") or row.get("image_source_url"),
        "extraction_route": row.get("extraction_route") or scan.get("mode"),
        "scan_id": scan.get("id"),
        "scan_scope": scan.get("scope"),
        "stock_state": row.get("stock_state") or "unknown",
        "stock_source": row.get("stock_source"),
        "regular_price_text": row.get("regular_price_text"),
        "sale_price_text": row.get("sale_price_text"),
        "original_price_text": row.get("original_price_text"),
        "currency": row.get("currency") or "LKR",
        "price_lkr": row.get("price_lkr"),
        "compare_at_lkr": row.get("compare_at_lkr"),
        "effective_price_lkr": row.get("effective_price_lkr"),
        "observed_at": observed_at,
        "first_seen_scan_id": first_seen_scan_id,
        "last_seen_scan_id": scan.get("id"),
        "missing_full_scans": 0,
        "first_missing_scan_id": None,
        "removed_at": None,
        "gone_confirmed_at": None,
        "out_of_stock_since": offer_status.out_of_stock_since(
            previous, row.get("stock_state"), observed_at
        ),
        "preorder": bool(row.get("preorder_tag")) or offer_status.is_preorder(row.get("title")),
        "low_stock_left": row.get("low_stock_left"),
    }
    if row.get("carried"):
        # A stored row passed through a repair read, not read again: it keeps what
        # the last real read said, including when that was.
        record.update({key: row.get(key) for key in CARRIED_COLUMNS})
        record["observed_at"] = row.get("observed_at") or observed_at
    return record


CARRIED_COLUMNS = (
    "missing_full_scans",
    "first_missing_scan_id",
    "removed_at",
    "gone_confirmed_at",
    "out_of_stock_since",
    "preorder",
    "low_stock_left",
)


def _own_variant_db_record(
    *,
    own_product_id: str,
    scan: dict[str, Any],
    row: dict[str, Any],
    observed_at: str,
    brand_key_value: str | None = None,
) -> dict[str, Any]:
    return {
        "own_product_id": own_product_id,
        "external_variant_id": str(row.get("external_variant_id") or ""),
        "sku": row.get("sku"),
        "barcode": row.get("barcode_raw"),
        "gtin": row.get("gtin"),
        "manufacturer_code": row.get("manufacturer_code"),
        "brand_key": brand_key_value,
        "title": row.get("title"),
        "options": {},
        "size_text": row.get("size_text"),
        "size_value": row.get("size_value"),
        "size_unit": row.get("size_unit"),
        "country_edition": row.get("country_edition"),
        "regular_price_text": row.get("regular_price_text"),
        "sale_price_text": row.get("sale_price_text"),
        "currency": row.get("currency") or "LKR",
        "price_lkr": row.get("price_lkr"),
        "compare_at_lkr": row.get("compare_at_lkr"),
        "effective_price_lkr": row.get("effective_price_lkr"),
        "stock_state": row.get("stock_state") or "unknown",
        "stock_source": row.get("stock_source"),
        "source_url": row.get("source_url"),
        # Own-catalogue image URL; stored as a string, never fetched server-side.
        "image_url": row.get("image_url") or row.get("image_source_url"),
        "extraction_route": row.get("extraction_route"),
        "scan_id": scan.get("id"),
        "scan_scope": scan.get("scope"),
        "observed_at": observed_at,
    }


def _existing_by_external(rows: Iterable[dict[str, Any]], id_field: str) -> dict[str, dict[str, Any]]:
    return {str(row.get(id_field) or ""): row for row in rows}


def _persist_own_catalogue(
    *,
    store_id: str,
    scan_id: str,
    observed_at: str,
    products: list[dict[str, Any]],
    db: Any,
    write_stop_check: Any = None,
    timings: dict[str, float] | None = None,
    known_brands: list[tuple[str, str, str]] | None = None,
) -> dict[str, Any]:
    """Persist our products and variants in chunks, preserving existing values.

    ``write_stop_check`` is shutdown/deadline only. A user Stop must not cancel
    the write: the rows are already in memory and the cursor may be ahead.
    """
    timings = timings if timings is not None else {}
    started = time.perf_counter()
    cpu_started = time.process_time()
    existing_products = repo.list_own_products_for_store(store_id, db=db)
    existing_by_external = _existing_by_external(existing_products, "external_product_id")
    product_rows = []
    variant_rows = []
    for product in products:
        external_id = str(product.get("external_product_id") or "")
        existing_product = existing_by_external.get(external_id)
        product_id = str(existing_product.get("id")) if existing_product else str(uuid.uuid4())
        # Our own feed leaves the vendor empty, so derive the brand from the
        # title with the same known-brand list the offers use (0.4).
        brand = _resolve_brand(
            {"brand_raw": product.get("vendor"), "brand_key": None, "title": product.get("title")},
            known_brands,
        )
        product_rows.append(
            {
                "id": product_id,
                "store_id": store_id,
                "external_product_id": external_id,
                "handle": product.get("handle"),
                "title": str(product.get("title") or ""),
                "vendor": product.get("vendor"),
                "brand_key": brand,
                "product_type": product.get("product_type"),
                "source_url": product.get("source_url"),
                "image_source_url": product.get("image_source_url"),
                "first_seen_scan_id": (
                    existing_product.get("first_seen_scan_id") if existing_product else scan_id
                ),
                "last_seen_scan_id": scan_id,
                "last_observed_at": observed_at,
            }
        )
        for variant in product.get("variants") or []:
            variant_rows.append(
                _own_variant_db_record(
                    own_product_id=product_id,
                    scan={"id": scan_id, "scope": "full_catalogue"},
                    row=variant,
                    observed_at=observed_at,
                    brand_key_value=brand,
                )
            )
    timings["own_prepare_sec"] = round(time.perf_counter() - started, 3)
    timings["own_prepare_cpu_sec"] = round(time.process_time() - cpu_started, 3)

    started = time.perf_counter()
    cpu_started = time.process_time()
    product_result = repo.upsert_own_products_bulk(
        product_rows, db=db, stop_check=write_stop_check
    )
    timings["own_products_persist_sec"] = round(time.perf_counter() - started, 3)
    timings["own_products_persist_cpu_sec"] = round(time.process_time() - cpu_started, 3)
    if not product_result["stopped"]:
        existing_variants = repo.select_all(
            repo.OWN_VARIANTS,
            filters=(("own_product_id", [row["id"] for row in product_rows]),),
            db=db,
        )
        barcode_by_variant = {
            (str(row.get("own_product_id")), str(row.get("external_variant_id"))): (
                row.get("barcode"),
                row.get("gtin"),
            )
            for row in existing_variants
        }
        for row in variant_rows:
            if row.get("barcode") and row.get("gtin"):
                continue
            previous = barcode_by_variant.get(
                (str(row.get("own_product_id")), str(row.get("external_variant_id")))
            )
            if not previous:
                continue
            if not row.get("barcode"):
                row["barcode"] = previous[0]
            if not row.get("gtin"):
                row["gtin"] = previous[1]
        started = time.perf_counter()
        cpu_started = time.process_time()
        variant_result = repo.upsert_own_variants_bulk(
            variant_rows, db=db, stop_check=write_stop_check
        )
        timings["own_variants_persist_sec"] = round(time.perf_counter() - started, 3)
        timings["own_variants_persist_cpu_sec"] = round(time.process_time() - cpu_started, 3)
    else:
        variant_result = {"rows": [], "chunks": 0, "stopped": True}
        timings["own_variants_persist_sec"] = 0.0

    return {
        "own_products": len(product_result["rows"]),
        "own_variants": len(variant_result["rows"]),
        "stopped_mid_write": bool(product_result["stopped"] or variant_result["stopped"]),
    }


def _persist_competitor_catalogue(
    *,
    store_row: dict[str, Any],
    scan: dict[str, Any],
    result: ExtractionResult,
    observed_at: str,
    previous_offers: list[dict[str, Any]],
    db: Any,
    stop_check: Any,
    timings: dict[str, float],
    known_brands: list[tuple[str, str, str]] | None = None,
    blocked: bool = False,
    progress: Any = None,
    write_stop_check: Any = None,
) -> dict[str, Any]:
    store_id = str(store_row["id"])
    scan_id = str(scan["id"])
    # The runs that fed this feed pass: this one, plus every earlier attempt the
    # checkpoint remembered. Their rows ARE this catalogue, so the event and
    # matching passes must see all of them. Scoped to this run alone, a resumed
    # scan would treat every product read before the block as missing.
    contributing = [str(value) for value in (scan.get("contributing_scan_ids") or []) if value]
    if scan_id not in contributing:
        contributing.append(scan_id)
    started = time.perf_counter()
    previous_by_key = {
        (
            str(row.get("external_product_id") or ""),
            str(row.get("variant_key") or ""),
        ): row
        for row in previous_offers
    }
    offer_rows = [
        _offer_db_record(
            store_id=store_id,
            scan=scan,
            row=row,
            observed_at=observed_at,
            first_seen_scan_id=previous_by_key.get(
                (
                    str(row.get("external_product_id") or ""),
                    str(row.get("variant_key") or ""),
                ),
                {"first_seen_scan_id": scan_id},
            ).get("first_seen_scan_id"),
            known_brands=known_brands,
            previous=previous_by_key.get(
                (
                    str(row.get("external_product_id") or ""),
                    str(row.get("variant_key") or ""),
                )
            ),
        )
        for row in result.offers
    ]
    timings["offer_prepare_sec"] = round(time.perf_counter() - started, 3)

    started = time.perf_counter()
    # INCREMENTAL_MATCHING.md: the hash must be taken from the state BEFORE this
    # scan overwrites it, so capture it here rather than after the upsert. An
    # offer whose matching inputs did not change cannot produce a new candidate,
    # so a tracked run can skip it.
    from product_intel.matching import offer_input_hash

    previous_input_hash = {
        (
            str(row.get("store_id") or ""),
            str(row.get("external_product_id") or ""),
            str(row.get("variant_key") or ""),
        ): offer_input_hash(row)
        for row in previous_offers
    }
    timings["offer_hash_prepare_sec"] = round(time.perf_counter() - started, 3)

    started = time.perf_counter()
    cpu_started = time.process_time()
    # write_stop_check is shutdown/deadline only: a user Stop must not cancel a
    # bounded write whose rows are already in memory.
    offer_result = repo.upsert_offers_bulk(
        offer_rows, db=db, stop_check=write_stop_check
    )
    timings["offers_persist_sec"] = round(time.perf_counter() - started, 3)
    timings["offers_persist_cpu_sec"] = round(time.process_time() - cpu_started, 3)
    summary = {
        "offers": len(offer_result["rows"]),
        "events": 0,
        "matches": 0,
        "missing": 0,
        "stopped_mid_write": bool(offer_result["stopped"]),
    }
    if offer_result["stopped"]:
        return summary

    # Events are built for a blocked run too, but only from what it actually
    # read: `build_change_events` reports observed price/stock/arrival changes
    # and leaves absence gated on a Complete full catalogue. Matching is still
    # skipped below, because a partial offer set must never question existing
    # matches. Skipping events here instead would LOSE the change: this run
    # already wrote the new value, so a later Complete run finds nothing to
    # compare and the price cut or sell-out is never reported at all.
    started = time.perf_counter()
    cpu_started = time.process_time()
    baseline_exists = repo.has_previous_complete_full_scan(store_id, scan_id, db=db)
    # The assembled catalogue: every row written by a contributing run, not just
    # the pages this run happened to read. Both the change comparison and the
    # absence check below must see the whole thing.
    assembled = (
        repo.offers_for_scans(store_id, contributing, db=db)
        if len(contributing) > 1
        else offer_result["rows"]
    )
    changes = events.build_change_events(
        previous_offers,
        assembled,
        store_id=store_id,
        scan_id=scan_id,
        result=result,
        baseline_exists=baseline_exists,
        observed_at=observed_at,
        status_offer_ids=repo.matched_offer_ids(store_id, db=db),
    )
    if changes["events"]:
        written = repo.record_events_bulk(changes["events"], db=db)
        summary["events"] = len(written["rows"])
    for update in changes["missing_updates"]:
        repo.mark_offer_missing(
            update["offer_id"],
            missing_full_scans=update["missing_full_scans"],
            first_missing_scan_id=update["first_missing_scan_id"],
            removed_at=update.get("removed_at"),
            gone_confirmed_at=update.get("gone_confirmed_at"),
            db=db,
        )
        summary["missing"] += 1
    timings["events_persist_sec"] = round(time.perf_counter() - started, 3)
    timings["events_persist_cpu_sec"] = round(time.process_time() - cpu_started, 3)

    if blocked:
        # The observed changes above are kept; matching is not run, because a
        # blocked store answered with only part of its catalogue and re-matching
        # from that would turn a block into false "unmatched" results.
        summary["skipped_matching"] = True
        return summary

    if progress:
        progress.update(phase="matching", records_read=len(offer_result["rows"]))
    started = time.perf_counter()
    cpu_started = time.process_time()
    own_variants = store_scope.own_variants_for_store(
        repo.list_own_variants(db=db), store_row.get("domain"), db=db
    )
    offers = repo.list_offers_for_store(store_id, db=db)
    timings["match_prepare_sec"] = round(time.perf_counter() - started, 3)
    timings["match_prepare_cpu_sec"] = round(time.process_time() - cpu_started, 3)
    existing_matches = repo.list_matches_for_store(store_id, db=db)
    matches = matching_service.build_and_persist(
        own_variants,
        offers,
        scan_id=scan_id,
        db=db,
        existing_matches=existing_matches,
        # The same bounded check as the offers: a Stop or the soft deadline has
        # already ended the reading, and what was saved still has to be matched.
        stop_check=write_stop_check,
        timings=timings,
        # A tracked scan re-reads a handful of pages, so the store's whole
        # catalogue does not need re-matching; only offers whose matching inputs
        # changed. A full scan always re-matches everything, which is also the
        # safety net the design note asks for.
        incremental=str(scan.get("scope") or "") != "full_catalogue"
        or str(scan.get("mode") or "") == "tracked",
        previous_input_hash=previous_input_hash,
    )
    summary["matches"] = len(matches)
    return summary


def handle_result(
    *,
    job: dict[str, Any],
    scan: dict[str, Any],
    store_row: dict[str, Any],
    result: ExtractionResult,
    db: Any,
    stop_check: Any = None,
    progress: Any = None,
    write_stop_check: Any = None,
) -> dict[str, Any]:
    store_id = str(store_row["id"])
    observed_at = _now()
    timings = summary_timings(result)
    blocked = str(result.status or "") == "blocked"
    summary = {
        "offers": 0,
        "own_products": 0,
        "own_variants": 0,
        "events": 0,
        "matches": 0,
        "missing": 0,
        "stopped_mid_write": False,
        "timings": timings,
    }
    if blocked and not result.offers and not result.own_products:
        # A block on the first page leaves nothing to save. Reading the previous
        # offers or the own catalogue here would cost two full-table reads to
        # write nothing, and a zero-result blocked scan must not touch any row.
        summary["skipped"] = "blocked_no_records"
        return summary

    started = time.perf_counter()
    cpu_started = time.process_time()
    previous_offers = repo.list_offers_for_store(store_id, db=db)
    timings["previous_read_sec"] = round(time.perf_counter() - started, 3)
    timings["previous_read_cpu_sec"] = round(time.process_time() - cpu_started, 3)
    # The known-brand vocabulary, used to derive a brand from the title when a
    # feed's brand field is empty or is the store's own name (CHECKPOINT 11B 0.2
    # and 0.4). Built once per result, from what the catalogue already holds.
    known_brands = build_known_brands(
        list(previous_offers) + list(repo.list_own_variants(db=db))
    )
    if progress:
        progress.update(phase="saving")

    if bool(store_row.get("is_own")):
        own = _persist_own_catalogue(
            store_id=store_id,
            scan_id=str(scan["id"]),
            observed_at=observed_at,
            products=list(result.own_products),
            db=db,
            write_stop_check=write_stop_check,
            timings=timings,
            known_brands=known_brands,
        )
        summary.update(own)
    else:
        competitor = _persist_competitor_catalogue(
            store_row=store_row,
            scan=scan,
            result=result,
            observed_at=observed_at,
            previous_offers=previous_offers,
            db=db,
            stop_check=stop_check,
            timings=timings,
            known_brands=known_brands,
            blocked=blocked,
            progress=progress,
            write_stop_check=write_stop_check,
        )
        summary.update(competitor)

    summary["timings"] = timings
    return summary


def measure_phases(fn: Any, timings: dict[str, Any]) -> Any:
    """Run ``fn`` and record its wall and CPU seconds as one phase.

    Used for the coarse phases (persist offers, matching, persist matches,
    events) so the report can say how much of each was CPU rather than waiting.
    """
    clock = PhaseClock()
    clock.start(fn.__name__ if hasattr(fn, "__name__") else "phase")
    try:
        return fn()
    finally:
        clock.stop()
        for name, wall in clock.wall.items():
            timings[f"{name}_sec"] = wall
        for name, cpu in clock.cpu.items():
            timings[f"{name}_cpu_sec"] = cpu


def _begin() -> tuple[float, float]:
    """Wall and CPU start marks for one phase."""
    return time.perf_counter(), time.process_time()


def _end(timings: dict[str, Any], name: str, marks: tuple[float, float]) -> None:
    """Record one phase's wall and CPU seconds under ``<name>_sec``.

    Both are recorded together so a phase can never have a wall time without a
    CPU time, which is what made the first CHECKPOINT 10 table show dashes.
    """
    wall_start, cpu_start = marks
    timings[f"{name}_sec"] = round(time.perf_counter() - wall_start, 3)
    timings[f"{name}_cpu_sec"] = round(time.process_time() - cpu_start, 3)


def summary_timings(result: ExtractionResult) -> dict[str, float]:
    return dict(result.timings or {})


class PhaseClock:
    """Wall and CPU seconds per phase, for the scan's timing record.

    Wall time says how long a phase took; CPU seconds say how much of that was
    this process working rather than waiting on the network or the database. The
    worker is single-threaded, so CPU seconds cannot exceed wall seconds except
    by the small amount the interpreter spends in GC between samples.
    """

    def __init__(self) -> None:
        self.wall: dict[str, float] = {}
        self.cpu: dict[str, float] = {}
        self._name: str | None = None
        self._wall_start = 0.0
        self._cpu_start = 0.0

    def start(self, name: str) -> None:
        self.stop()
        self._name = name
        self._wall_start = time.perf_counter()
        self._cpu_start = time.process_time()

    def stop(self) -> None:
        if self._name is None:
            return
        self.wall[self._name] = round(time.perf_counter() - self._wall_start, 3)
        self.cpu[self._name] = round(time.process_time() - self._cpu_start, 3)
        self._name = None

    def record(self, name: str, *, wall: float, cpu: float) -> None:
        """Record a phase measured elsewhere (for example the fetch)."""
        self.wall[name] = round(wall, 3)
        self.cpu[name] = round(cpu, 3)

    def as_dict(self) -> dict[str, dict[str, float]]:
        return {"wall_sec": dict(self.wall), "cpu_sec": dict(self.cpu)}

    def add_to(self, timings: dict[str, Any]) -> None:
        timings["phase_wall_sec"] = dict(self.wall)
        timings["phase_cpu_sec"] = dict(self.cpu)
        timings["cpu_total_sec"] = round(sum(self.cpu.values()), 3)


def _is_transient_write_error(exc: BaseException) -> bool:
    from product_intel.errors import is_transient_error

    return is_transient_error(exc)


def _persist_result_with_retry(
    *,
    job: dict[str, Any],
    scan: dict[str, Any],
    store_row: dict[str, Any],
    result: ExtractionResult,
    db: Any,
    attempts: int = 3,
    stop_check: Any = None,
    progress: Any = None,
    write_stop_check: Any = None,
) -> dict[str, Any]:
    last_error: BaseException | None = None
    for attempt in range(1, attempts + 1):
        try:
            return handle_result(
                job=job,
                scan=scan,
                store_row=store_row,
                result=result,
                db=db,
                stop_check=stop_check,
                progress=progress,
                write_stop_check=write_stop_check,
            )
        except Exception as exc:  # noqa: BLE001 - retry only transient writes
            last_error = exc
            if not _is_transient_write_error(exc) or attempt >= attempts:
                raise
            logger.warning(
                "transient Product Intel write error for %s (attempt %s/%s); retrying",
                store_row.get("domain"),
                attempt,
                attempts,
                exc_info=True,
            )
            time.sleep(1.5 * attempt)
    raise last_error or RuntimeError("result write failed")


def _store_scan_fields(result: ExtractionResult, client: Any = None) -> dict[str, Any]:
    return {
        "status": result.status or "failed",
        "scope": result.scope,
        "finished_at": _now(),
        "pages_attempted": result.pages_attempted,
        "pages_read": result.pages_read,
        "records_read": result.records_read,
        "expected_records": result.expected_records,
        "price_parse_rate": result.price_parse_rate,
        "duration_sec": result.duration_sec,
        "request_count": result.request_count,
        "cost_usd": result.cost_usd,
        "http_status": result.http_status,
        "error_class": result.error_class,
        "errors": result.errors,
        "note": "; ".join(result.notes)[:1000] if result.notes else None,
    }


def _expected_value(row: dict[str, Any] | None, key: str) -> int | None:
    try:
        return int((row or {}).get(key) or 0) or None
    except (TypeError, ValueError):
        return None


class ScanProgress:
    """The job's live progress, in the existing details JSONB.

    One extra write at most every five seconds. A phase change always writes, so
    the UI moves immediately between reading, waiting, matching and saving. The
    expected totals come from the store's last Complete full scan; a partial or
    blocked scan can never lower them.
    """

    def __init__(
        self,
        *,
        job: dict[str, Any],
        scan: dict[str, Any],
        store_row: dict[str, Any],
        worker_id: str,
        db: Any,
        interval_sec: float = 5.0,
    ):
        self.job_id = str(job.get("id") or "")
        self.worker_id = worker_id
        self.db = db
        self.interval_sec = float(interval_sec)
        self.details = dict(job.get("details") or {})
        rows = repo.list_scan_store_rows(str(scan.get("id") or ""), db=db)
        rows = sorted(rows, key=lambda row: str(row.get("created_at") or ""))
        store_ids = [str(row.get("store_id") or "") for row in rows]
        store_id = str(store_row.get("id") or "")
        self.stores_total = len(store_ids)
        self.store_index = store_ids.index(store_id) + 1 if store_id in store_ids else 1
        last_complete = repo.last_complete_full_scan(
            store_id,
            before_scan_id=str(scan.get("id") or ""),
            db=db,
        )
        self.progress = {
            "phase": "waking",
            "store_index": self.store_index,
            "stores_total": self.stores_total,
            "pages_read": 0,
            "pages_expected": _expected_value(last_complete, "pages_read"),
            "records_read": 0,
            "records_expected": _expected_value(last_complete, "records_read"),
            "waiting_until": None,
            "updated_at": _now(),
        }
        self._last_write = 0.0
        self._direct_responses = 0
        self._fallback_pages = 0
        self.write(force=True)

    def update(self, *, force: bool = False, **fields) -> None:
        phase = fields.get("phase")
        if phase is not None and phase != self.progress.get("phase"):
            force = True
        self.progress.update(fields)
        if fields.get("phase") == "reading_catalogue":
            self.progress["waiting_until"] = None
        self.progress["updated_at"] = _now()
        self.write(force=force)

    def write(self, *, force: bool = False) -> None:
        now = time.monotonic()
        if not force and now - self._last_write < self.interval_sec:
            return
        self.details["progress"] = dict(self.progress)
        try:
            repo.heartbeat_job(
                self.job_id,
                self.worker_id,
                details=self.details,
                db=self.db,
            )
        except Exception:  # noqa: BLE001 - progress must never fail a scan
            logger.warning("could not write Product Intel progress", exc_info=True)
            return
        self._last_write = now

    def request_tick(self, info: dict[str, Any]) -> None:
        if int(info.get("status") or 0) == 429:
            return
        # Counted here rather than taken from the request ordinal: the ordinal
        # includes attempts that got no answer and excludes fallback pages.
        self._direct_responses += 1
        self._report_pages()

    def page_tick(self) -> None:
        """One page delivered by the Bright Data fallback."""
        self._fallback_pages += 1
        self._report_pages()

    def _report_pages(self) -> None:
        # The first direct response of a scan is robots.txt.
        pages = max(0, self._direct_responses - 1) + self._fallback_pages
        if pages > int(self.progress.get("pages_read") or 0):
            self.update(phase="reading_catalogue", pages_read=pages)

    def wait_tick(self, info: dict[str, Any]) -> None:
        remaining = max(0.0, float(info.get("remaining_sec") or 0.0))
        self.update(
            phase="waiting_rate_limit",
            pages_read=max(0, int(info.get("request_ordinal") or 0) - 1),
            waiting_until=(
                datetime.now(timezone.utc) + timedelta(seconds=remaining)
            ).isoformat(),
        )

    def note_result(self, result: ExtractionResult) -> None:
        self.progress["pages_read"] = result.pages_read
        self.progress["records_read"] = result.records_read
        if result.retrieval:
            # Per-store transport facts. There is still no details column on
            # product_intel_store_scans, so the job's existing JSONB carries them,
            # exactly as it already carries progress and the rate limit.
            self.details["brightdata"] = dict(result.retrieval)
        rate_limit = result.rate_limit
        if rate_limit:
            self.details["rate_limit"] = {
                **rate_limit,
                "pages_read": result.pages_read,
            }
            retry_after = rate_limit.get("retry_after_sec")
            if retry_after is not None:
                self.details["retry_after_sec"] = retry_after
                # A refused retry and a deferred store are the same story to a
                # reader: nothing will be requested before this instant.
                if result.status == "blocked" and result.error_class in (
                    "http_429",
                    "http_429_cooldown",
                ):
                    self.details["retry_at"] = (
                        datetime.now(timezone.utc)
                        + timedelta(seconds=float(retry_after))
                    ).isoformat()
        self.write(force=True)

    def finish(self, result: ExtractionResult) -> None:
        self.update(
            phase="done",
            pages_read=result.pages_read,
            records_read=result.records_read,
            waiting_until=None,
        )

    def job_details(self, summary: dict[str, Any], result: ExtractionResult) -> dict[str, Any]:
        return {
            **self.details,
            "summary": summary,
            "notes": result.notes,
            "timings": summary.get("timings", {}),
        }


def _rollback_feed_cursor(result: ExtractionResult | None) -> None:
    """Put the cursor back when persistence did not store the read pages.

    Best effort: if the rollback itself fails, the Complete-time coverage check
    is the backstop, so the failure is logged loudly and the scan continues to a
    truthful terminal state.
    """
    rollback = getattr(result, "checkpoint_rollback", None) if result is not None else None
    if not callable(rollback):
        return
    try:
        rollback()
    except Exception:  # noqa: BLE001 - the coverage check will catch it
        logger.error(
            "could not roll back the feed cursor; the coverage check will catch it",
            exc_info=True,
        )


def _persistence_note(
    result: ExtractionResult,
    summary: dict[str, Any],
    store_row: dict[str, Any],
    *,
    verb: str,
) -> str:
    """What was actually saved, never the old "observed rows are kept" claim."""
    is_own = bool(store_row.get("is_own"))
    saved = summary.get("own_products") if is_own else summary.get("offers")
    expected = (
        len(result.own_products) if is_own else int(result.records_read or 0)
    )
    page = getattr(result, "checkpoint_resume_from", None)
    page_text = (
        f"; the feed cursor was reset to page {page}" if page else ""
    )
    return f"persistence {verb} after {saved} of {expected} products{page_text}"


def _stored_product_count(store_id: str, scan_id: str, *, is_own: bool, db: Any) -> int:
    try:
        return len(
            repo.stored_product_ids_for_scans(
                store_id, [scan_id], is_own=is_own, db=db
            )
        )
    except Exception:  # noqa: BLE001 - the note must not fail the failure path
        return 0


def process_job(job_id: str, worker_id: str, *, db: Any = None, heartbeat: ProductIntelHeartbeat | None = None) -> bool:
    db = db or get_db()
    job = repo.get_scan_job(job_id, db=db)
    if not job or str(job.get("status")) != "running" or str(job.get("worker_id")) != worker_id:
        return False
    scan = repo.get_scan(str(job.get("scan_id")), db=db)
    store_row = repo.get_store(str(job.get("store_id")), db=db)
    if not scan or not store_row:
        repo.finish_job(job_id, worker_id, "failed", error_class="missing", error_message="scan or store missing", db=db)
        return False

    scan_id = str(scan["id"])
    store_id = str(store_row["id"])
    started = _now()
    repo.mark_scan_running(scan_id, db=db)
    repo.update_store_scan(scan_id, store_id, {"status": "running", "started_at": started}, db=db)
    if heartbeat:
        heartbeat.beat(job)
    control = JobControl(job, scan, db=db)
    progress = ScanProgress(
        job=job,
        scan=scan,
        store_row=store_row,
        worker_id=worker_id,
        db=db,
    )
    result = None
    try:
        progress.update(phase="reading_catalogue")
        result = dispatch_extraction(
            job,
            scan,
            store_row,
            control=control,
            db=db,
            progress=progress,
        )
        progress.note_result(result)
        summary = _persist_result_with_retry(
            job=job,
            scan=scan,
            store_row=store_row,
            result=result,
            db=db,
            stop_check=control.should_stop,
            progress=progress,
            # A user Stop must not cancel the bounded row write; shutdown and the
            # deadline still abort it, and then the cursor is rolled back.
            write_stop_check=control.should_abort_write,
        )
        fields = _store_scan_fields(result)
        if summary.get("stopped_mid_write"):
            _rollback_feed_cursor(result)
            if fields["status"] not in ("blocked", "failed"):
                fields["status"] = "partial"
            fields["error_class"] = fields["error_class"] or (control.reason or "stopped")
            fields["note"] = _persistence_note(
                result, summary, store_row, verb="stopped"
            )
        repo.update_store_scan(scan_id, store_id, fields, db=db)
        summary["timings"]["total_sec"] = round(
            summary.get("timings", {}).get("fetch_sec", 0.0)
            + sum(
                value
                for key, value in summary.get("timings", {}).items()
                if key.endswith("_sec") and key != "fetch_sec" and isinstance(value, (int, float))
            ),
            3,
        )
        progress.finish(result)
        repo.finish_job(
            job_id,
            worker_id,
            fields["status"],
            error_class=result.error_class,
            error_message=(result.errors[-1]["message"] if result.errors else None),
            details=progress.job_details(summary, result),
            db=db,
        )
        logger.info(
            "store scan %s %s: %s records, %s events, %s matches; timings %s",
            store_row.get("domain"),
            fields["status"],
            result.records_read,
            summary["events"],
            summary["matches"],
            json.dumps(summary.get("timings", {}), sort_keys=True),
        )
    except Exception as exc:  # noqa: BLE001 - one store never kills the worker
        logger.exception("Product Intel store scan failed: %s", store_row.get("domain"))
        _rollback_feed_cursor(result)
        is_own = bool(store_row.get("is_own"))
        saved = _stored_product_count(store_id, scan_id, is_own=is_own, db=db)
        expected = 0
        page = None
        if result is not None:
            expected = (
                len(result.own_products) if is_own else int(result.records_read or 0)
            )
            page = getattr(result, "checkpoint_resume_from", None)
        note = f"persistence failed after {saved} of {expected} products"
        if page:
            note += f"; the feed cursor stays on page {page}"
        failure_fields = _store_scan_fields(result) if result else {}
        failure_fields.update(
            {
                "status": "failed",
                "finished_at": _now(),
                "error_class": "exception",
                "errors": [{"class": "exception", "message": str(exc)[:500]}],
                "note": note,
            }
        )
        repo.update_store_scan(
            scan_id,
            store_id,
            failure_fields,
            db=db,
        )
        repo.finish_job(
            job_id,
            worker_id,
            "failed",
            error_class="exception",
            error_message=str(exc)[:500],
            db=db,
        )
    finally:
        repo.finalize_scan(scan_id, db=db)
        # Every terminal store status bumps the epoch: complete, partial,
        # stopped and failed all leave rows a snapshot may have missed. A failed
        # bump must not fail the scan, so it is logged and swallowed.
        try:
            epoch_started = time.perf_counter()
            epoch_cpu_started = time.process_time()
            repo.bump_data_epoch(
                f"scan:{store_row.get('domain')}:{scan_id}", db=db
            )
            logger.info(
                "epoch bump %s: %.3fs wall, %.3fs cpu",
                store_row.get("domain"),
                time.perf_counter() - epoch_started,
                time.process_time() - epoch_cpu_started,
            )
        except Exception:  # noqa: BLE001 - the scan itself already succeeded
            logger.warning("could not bump the Product Intel data epoch", exc_info=True)
        if heartbeat:
            heartbeat.beat(None)
    return True


def recover_stale_jobs(*, db: Any = None, stale_after_sec: int | None = None) -> int:
    db = db or get_db()
    seconds = stale_after_sec if stale_after_sec is not None else _int_env("PRODUCT_INTEL_STALE_RUNNING_SEC", 600)
    cutoff = (datetime.now(timezone.utc) - timedelta(seconds=seconds)).isoformat()
    closed = 0
    for job in repo.list_stale_running_jobs(cutoff, db=db):
        scan_id = str(job.get("scan_id") or "")
        store_id = str(job.get("store_id") or "")
        parent = repo.get_scan(scan_id, db=db) if scan_id else None
        stopped = bool(parent and parent.get("stop_requested_at"))
        if not repo.close_stale_job(job, stopped=stopped, db=db):
            continue
        if scan_id and store_id:
            store_fields = (
                {
                    "status": "partial",
                    "finished_at": _now(),
                    "error_class": "stopped",
                    "note": "Stopped by user; the worker went offline",
                }
                if stopped
                else {
                    "status": "failed",
                    "finished_at": _now(),
                    "error_class": "stale",
                    "errors": [{"class": "stale", "message": "Product Intel worker heartbeat expired"}],
                }
            )
            repo.update_store_scan(
                scan_id,
                store_id,
                store_fields,
                db=db,
            )
            repo.finalize_scan(scan_id, db=db)
        closed += 1
    return closed


class ProductIntelWorker:
    def __init__(self, *, worker_id: str | None = None, db: Any = None):
        self.db = db or get_db()
        self.worker_id = worker_id or os.getenv("PRODUCT_INTEL_WORKER_ID") or (
            f"{socket.gethostname()}:{os.getpid()}"
        )
        self.heartbeat = ProductIntelHeartbeat(self.db, self.worker_id)

    def _run_check(self) -> bool:
        """One queued "Check price" goes ahead of the next store scan."""
        from product_intel import checks

        try:
            return checks.process_next_check(self.worker_id, db=self.db)
        except Exception:  # noqa: BLE001 - e.g. migration 062 not applied
            logger.warning("could not read the price check queue", exc_info=True)
            return False

    def _run_search(self) -> bool:
        """One queued "Search stores" also goes ahead of the next store scan."""
        from product_intel import search

        try:
            return search.process_next_search(self.worker_id, db=self.db)
        except Exception:  # noqa: BLE001 - e.g. migration 064 not applied
            logger.warning("could not read the store search queue", exc_info=True)
            return False

    def run_once(self) -> bool:
        if self._run_check() or self._run_search():
            return True
        recover_stale_jobs(db=self.db)
        job = repo.claim_next_job(self.worker_id, db=self.db)
        if not job:
            return False
        return process_job(
            str(job["id"]),
            self.worker_id,
            db=self.db,
            heartbeat=self.heartbeat,
        )

    def run_forever(self) -> int:
        idle_exit = _int_env("PRODUCT_INTEL_WORKER_IDLE_EXIT_SEC", 60)
        poll = max(0.5, float(_int_env("PRODUCT_INTEL_WORKER_POLL_SEC", 5)))
        # One claim RPC per empty pass. At the 5 s base interval an idle worker
        # issues 720 claims an hour; this spaces them out to 30 s while the idle
        # exit stays measured on the same real clock, so the worker still leaves
        # after PRODUCT_INTEL_WORKER_IDLE_EXIT_SEC of genuine emptiness.
        backoff = IdlePollBackoff(
            base_interval_sec=poll,
            max_interval_sec=max(poll, float(_int_env("PRODUCT_INTEL_WORKER_MAX_POLL_SEC", 30))),
        )
        recover_stale_jobs(db=self.db)
        # Pick up competitors added in Settings since the last run (best effort).
        store_sync.sync_quietly(db=self.db)
        self.heartbeat.start()
        last_work = time.monotonic()
        try:
            while not SHUTDOWN.is_set():
                if self._run_check():
                    last_work = time.monotonic()
                    backoff.on_work()
                    continue
                job = repo.claim_next_job(self.worker_id, db=self.db)
                if job:
                    process_job(
                        str(job["id"]),
                        self.worker_id,
                        db=self.db,
                        heartbeat=self.heartbeat,
                    )
                    last_work = time.monotonic()
                    backoff.on_work()
                    continue
                if idle_exit > 0 and time.monotonic() - last_work >= idle_exit:
                    logger.info("Product Intel worker idle for %ss; exiting", idle_exit)
                    break
                time.sleep(backoff.on_idle())
        finally:
            self.heartbeat.stop()
        return 0


def _install_signals() -> None:
    def handle(signum, _frame):
        logger.info("Product Intel worker received signal %s; stopping", signum)
        SHUTDOWN.set()

    for name in ("SIGINT", "SIGTERM"):
        value = getattr(signal, name, None)
        if value is not None:
            try:
                signal.signal(value, handle)
            except (ValueError, OSError):
                pass


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run the separate Product Intel worker")
    parser.add_argument("--once", action="store_true", help="claim and process one job, then exit")
    parser.add_argument("--worker-id", default=None)
    args = parser.parse_args(argv)
    logging.basicConfig(
        level=os.getenv("PRODUCT_INTEL_LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    _install_signals()
    from company_guard import enforce as enforce_company

    enforce_company()  # refuses to run against another company's database
    worker = ProductIntelWorker(worker_id=args.worker_id)
    if args.once:
        return 0 if worker.run_once() else 1
    return worker.run_forever()


if __name__ == "__main__":
    raise SystemExit(main())
