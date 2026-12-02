"""The feed cursor must never run ahead of the rows it claims were read.

Evidence this pins (own store, 2026-12-02):
  * scan ecb0d08f read page 1, was cancelled during result persistence, and
    stored NO own products/variants while its cursor had already advanced to
    page 2;
  * scan 28935c59 resumed at page 2, assembled 997 records instead of 1,245 and
    ended Partial - page 1 was gone for good.

The invariant under test is one sentence: before a scan may finish Complete (or
leave its cursor ahead), every page it says it read must have its rows stored.
A stop may end the READING; it must not cancel the bounded WRITE, and if the
write fails the cursor must not stay ahead of the unsaved pages.

Every test is fakes only: no database, no network.
"""

from __future__ import annotations

import json
import logging
from datetime import datetime, timezone

import pytest

from product_intel import worker
from product_intel.models import ExtractionResult
from tests.product_intel_fake_db import FakeDb, FakeQuery, FakeResult

STOP_AT = "2026-12-02T05:43:00+00:00"
PAGE = 250


# --------------------------------------------------------------- fixtures ----


def _store(is_own: bool) -> dict:
    return {
        "id": "s1",
        "domain": "cosmetics.lk" if is_own else "shop1.lk",
        "display_name": "Cosmetics.lk" if is_own else "Shop 1",
        "is_own": is_own,
        "platform": "shopify",
        "extraction_route": "shopify_feed_country_lk" if is_own else "shopify_feed",
        "base_url": "https://u71ajc-11.myshopify.com" if is_own else "https://shop1.lk",
        "feed_origin": "https://u71ajc-11.myshopify.com" if is_own else "https://shop1.lk",
        "brand_source": "vendor",
        "stock_source": "country_lk_feed" if is_own else "feed",
        "is_enabled": True,
    }


def _scan(scan_id: str, **overrides) -> dict:
    row = {
        "id": scan_id,
        "mode": "full_catalogue",
        "scope": "full_catalogue",
        "status": "queued",
        "stop_requested_at": None,
    }
    row.update(overrides)
    return row


def _job(job_id: str, scan_id: str) -> dict:
    return {
        "id": job_id,
        "scan_id": scan_id,
        "store_id": "s1",
        "status": "running",
        "worker_id": "worker-1",
        "soft_deadline_sec": 3600,
    }


def _store_scan(scan_id: str, status: str = "queued", **overrides) -> dict:
    row = {
        "id": f"ss-{scan_id}",
        "scan_id": scan_id,
        "store_id": "s1",
        "status": status,
        "scope": "full_catalogue",
        "records_read": 0,
        "errors": [],
    }
    row.update(overrides)
    return row


def _checkpoint(**overrides) -> dict:
    row = {
        "id": "cp-1",
        "store_id": "s1",
        "feed_pass": "country_lk",
        "next_page": 2,
        "pages_read_total": 1,
        "products_read_total": PAGE,
        "contributing_scan_ids": ["scan-1"],
        "page_size": 250,
        "feed_host": "u71ajc-11.myshopify.com",
        "last_429_at": None,
        "pages_read_before_last_429": None,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    row.update(overrides)
    return row


def _own_product(index: int) -> dict:
    return {
        "external_product_id": f"p{index}",
        "handle": f"p{index}",
        "title": f"Product {index} 100ml",
        "vendor": "Brand",
        "product_type": "Test",
        "source_url": f"https://cosmetics.lk/products/p{index}",
        "image_source_url": None,
        "variants": [
            {
                "external_variant_id": f"v{index}",
                "variant_key": f"v{index}",
                "title": "Default Title",
                "sku": f"SKU{index}",
                "barcode_raw": None,
                "gtin": None,
                "stock_state": "in_stock",
                "stock_source": "country_lk_feed",
                "currency": "LKR",
                "price_lkr": 1000.0,
                "effective_price_lkr": 1000.0,
                "source_url": f"https://cosmetics.lk/products/p{index}",
                "extraction_route": "shopify_feed_country_lk",
            }
        ],
    }


def _offer(index: int) -> dict:
    return {
        "external_product_id": f"p{index}",
        "external_variant_id": f"v{index}",
        "variant_key": f"v{index}",
        "handle": f"p{index}",
        "title": f"Product {index} 100ml",
        "brand_raw": "Brand",
        "product_type": "Test",
        "stock_state": "in_stock",
        "stock_source": "feed",
        "currency": "LKR",
        "price_lkr": 1000.0,
        "effective_price_lkr": 1000.0,
        "source_url": f"https://shop1.lk/products/p{index}",
        "extraction_route": "shopify_feed",
    }


def _page_result(is_own: bool, start: int, count: int, *, status: str) -> ExtractionResult:
    result = ExtractionResult(
        store_domain="cosmetics.lk" if is_own else "shop1.lk",
        route="shopify_feed_country_lk" if is_own else "shopify_feed",
        status=status,
        scope="full_catalogue",
    )
    result.pages_attempted = 1
    result.pages_read = 1
    result.records_read = count
    # read_feed builds offers for every product, our own included; own_products is
    # the extra own-catalogue view. A fake with only one of them is not the shape
    # the worker actually sees.
    result.offers = [_offer(index) for index in range(start, start + count)]
    if is_own:
        for row in result.offers:
            row["extraction_route"] = "shopify_feed_country_lk"
        result.own_products = [_own_product(index) for index in range(start, start + count)]
    return result


class _CappedQuery(FakeQuery):
    """PostgREST's 1,000-row default cap on an unpaginated select."""

    def execute(self):
        result = super().execute()
        if self.op == "select" and self.limit_n is None:
            rows = list(result.data or [])
            if len(rows) > 1000:
                self.db.capped_reads += 1
                return FakeResult(rows[:1000])
        return result


class _CappedDb(FakeDb):
    """The in-memory client, with the server's row cap enforced."""

    def __init__(self, tables=None):
        super().__init__(tables)
        self.capped_reads = 0

    def table(self, name):
        return _CappedQuery(self, name)


class _FakeClient:
    requests_made = 0
    rate_limit_events: list = []

    def set_host_interval_override(self, *_args, **_kwargs):
        return None

    def set_host_retry_limit(self, *_args, **_kwargs):
        return None

    def cooldown_remaining(self, _host):
        return 0.0

    def close(self):
        return None


def _stored_row(is_own: bool, index: int) -> dict:
    if is_own:
        return {
            "id": f"op{index:05d}",
            "store_id": "s1",
            "external_product_id": f"prev{index}",
            "last_seen_scan_id": "scan-0",
        }
    return {
        "id": f"of{index:05d}",
        "store_id": "s1",
        "external_product_id": f"prev{index}",
        "variant_key": f"v{index}",
        "scan_id": "scan-0",
    }


def _db(
    is_own: bool,
    *,
    baseline_records: int,
    checkpoint: dict | None = None,
    capped: bool = False,
) -> FakeDb:
    if checkpoint is not None:
        checkpoint = dict(checkpoint)
        # Our own store reads the country=LK pass; a competitor reads the plain feed.
        checkpoint["feed_pass"] = "country_lk" if is_own else "plain"
        checkpoint["feed_host"] = (
            "u71ajc-11.myshopify.com" if is_own else "shop1.lk"
        )
    tables = {
        "product_intel_stores": [_store(is_own)],
        "product_intel_scans": [_scan("scan-1")],
        "product_intel_scan_jobs": [_job("j1", "scan-1")],
        "product_intel_store_scans": [
            _store_scan(
                "scan-0",
                status="complete",
                records_read=baseline_records,
                finished_at="2026-12-01T00:00:00+00:00",
            ),
            _store_scan("scan-1"),
        ],
        "product_intel_feed_checkpoints": [checkpoint] if checkpoint else [],
        "product_intel_offers": [],
        "product_intel_own_products": [],
        "product_intel_own_variants": [],
        "product_intel_matches": [],
        "product_intel_events": [],
    }
    return _CappedDb(tables) if capped else FakeDb(tables)


def _run(
    monkeypatch,
    db: FakeDb,
    *,
    is_own: bool,
    start: int,
    count: int,
    status: str,
    stop_after_read: bool,
    save_cursor: dict | None,
    retrieval: dict | None = None,
) -> ExtractionResult:
    """Run one store job with a scripted feed read."""

    def fake_read_feed(_client, store, **kwargs):
        if save_cursor:
            kwargs["checkpoint"](save_cursor)
        if stop_after_read:
            db.tables["product_intel_scans"][0]["stop_requested_at"] = STOP_AT
        result = _page_result(is_own, start, count, status=status)
        if retrieval is not None:
            result.retrieval = dict(retrieval)
        return result

    monkeypatch.setattr(worker, "PoliteHttp", lambda **_kwargs: _FakeClient())
    monkeypatch.setattr(worker.shopify, "read_feed", fake_read_feed)
    job = db.tables["product_intel_scan_jobs"][0]
    return worker.process_job(job["id"], "worker-1", db=db)


def _stored_products(db: FakeDb, is_own: bool) -> set[str]:
    if is_own:
        return {
            str(row.get("external_product_id") or "")
            for row in db.tables.get("product_intel_own_products", [])
        }
    return {
        str(row.get("external_product_id") or "")
        for row in db.tables.get("product_intel_offers", [])
    }


def _scan_row(db: FakeDb, scan_id: str) -> dict:
    return next(
        row
        for row in db.tables["product_intel_store_scans"]
        if str(row.get("scan_id")) == scan_id
    )


# --------------------------------------------------------------- the tests ----


@pytest.fixture(autouse=True)
def _no_shutdown():
    worker.SHUTDOWN.clear()
    yield
    worker.SHUTDOWN.clear()


@pytest.mark.parametrize("is_own", [True, False], ids=["own-store", "competitor"])
def test_a_stop_during_persistence_still_saves_every_page_it_read(monkeypatch, is_own):
    """A stop may end the read; it must not cancel the bounded write.

    The page-1 rows are already in memory. If they are dropped while the cursor
    sits on page 2, the next run can never see page 1 again.
    """
    db = _db(is_own, baseline_records=PAGE + 1)

    _run(
        monkeypatch,
        db,
        is_own=is_own,
        start=0,
        count=PAGE,
        status="partial",
        stop_after_read=True,
        save_cursor={"next_page": 2, "pages_read": 1, "products_read": PAGE, "refused": False},
    )

    stored = _stored_products(db, is_own)
    assert len(stored) == PAGE, "every product read before the stop must be stored"
    checkpoint = db.tables["product_intel_feed_checkpoints"][0]
    assert checkpoint["next_page"] == 2, "the cursor may advance only behind stored rows"


@pytest.mark.parametrize("is_own", [True, False], ids=["own-store", "competitor"])
def test_a_stop_during_persistence_never_leaves_the_cursor_ahead(monkeypatch, is_own):
    """All rows saved, or the cursor stays on the first unsaved page - never both wrong."""
    db = _db(is_own, baseline_records=PAGE + 1)

    _run(
        monkeypatch,
        db,
        is_own=is_own,
        start=0,
        count=PAGE,
        status="partial",
        stop_after_read=True,
        save_cursor={"next_page": 2, "pages_read": 1, "products_read": PAGE, "refused": False},
    )

    stored = len(_stored_products(db, is_own))
    checkpoint = db.tables["product_intel_feed_checkpoints"][0]
    assert stored == PAGE or checkpoint["next_page"] <= 1, (
        f"{stored} rows stored but the cursor is on page {checkpoint['next_page']}"
    )


@pytest.mark.parametrize("is_own", [True, False], ids=["own-store", "competitor"])
def test_the_next_run_keeps_page_one(monkeypatch, is_own):
    """Run 1 is stopped while saving; run 2 resumes on page 2 and finishes.

    Whatever the run-1 outcome, the final catalogue must contain page 1's
    products. They are either saved by run 1 or re-read after a cursor reset.
    """
    db = _db(is_own, baseline_records=PAGE + 1)

    _run(
        monkeypatch,
        db,
        is_own=is_own,
        start=0,
        count=PAGE,
        status="partial",
        stop_after_read=True,
        save_cursor={"next_page": 2, "pages_read": 1, "products_read": PAGE, "refused": False},
    )

    # If the fix chose a cursor reset instead of finishing the write, the next
    # run must start from page 1. Otherwise it resumes on page 2.
    checkpoint = db.tables["product_intel_feed_checkpoints"][0]
    expected_start = int(checkpoint["next_page"])
    seen: list[int] = []

    db.tables["product_intel_scans"].append(_scan("scan-2"))
    db.tables["product_intel_scan_jobs"] = [_job("j2", "scan-2")]
    db.tables["product_intel_store_scans"].append(_store_scan("scan-2"))

    def fake_read_feed(_client, _store, **kwargs):
        seen.append(int(kwargs["start_page"]))
        kwargs["checkpoint"](
            {
                "next_page": int(kwargs["start_page"]) + 1,
                "pages_read": 1,
                "products_read": 1,
                "refused": False,
            }
        )
        return _page_result(is_own, 900, 1, status="complete")

    monkeypatch.setattr(worker, "PoliteHttp", lambda **_kwargs: _FakeClient())
    monkeypatch.setattr(worker.shopify, "read_feed", fake_read_feed)
    worker.process_job("j2", "worker-1", db=db)

    assert seen == [expected_start]
    stored = _stored_products(db, is_own)
    assert len(stored) == PAGE + 1, (
        f"page 1 is missing from the final catalogue ({len(stored)} of {PAGE + 1} products)"
    )


@pytest.mark.parametrize("is_own", [True, False], ids=["own-store", "competitor"])
def test_a_cursor_whose_contributing_run_stored_nothing_cannot_complete(monkeypatch, is_own):
    """The evidence state: checkpoint says 250 products, contributing run has none."""
    db = _db(
        is_own,
        # Small baseline so the 3% drift rule cannot be what catches this.
        baseline_records=1,
        checkpoint=_checkpoint(
            next_page=2,
            pages_read_total=1,
            products_read_total=PAGE,
            contributing_scan_ids=["scan-0"],
        ),
    )

    _run(
        monkeypatch,
        db,
        is_own=is_own,
        start=PAGE,
        count=1,
        status="complete",
        stop_after_read=False,
        save_cursor={"next_page": 3, "pages_read": 1, "products_read": 1, "refused": False},
    )

    row = _scan_row(db, "scan-1")
    assert row["status"] != "complete", f"a catalogue missing a whole page cannot be Complete: {row}"
    assert "earlier pages were not saved" in str(row.get("note") or ""), str(row) 
    checkpoint = db.tables["product_intel_feed_checkpoints"][0]
    assert checkpoint["next_page"] == 1, "the missing pages must be re-read"


@pytest.mark.parametrize("is_own", [True, False], ids=["own-store", "competitor"])
def test_a_persistence_exception_does_not_leave_the_cursor_ahead(monkeypatch, is_own):
    """If the write fails, the cursor stays on the first page it could not save."""
    db = _db(is_own, baseline_records=PAGE + 1)

    def boom(*_args, **_kwargs):
        raise RuntimeError("database refused the write")

    target = "upsert_own_products_bulk" if is_own else "upsert_offers_bulk"
    monkeypatch.setattr(worker.repo, target, boom)

    _run(
        monkeypatch,
        db,
        is_own=is_own,
        start=0,
        count=PAGE,
        status="partial",
        stop_after_read=False,
        save_cursor={"next_page": 2, "pages_read": 1, "products_read": PAGE, "refused": False},
    )

    row = _scan_row(db, "scan-1")
    assert row["status"] == "failed"
    checkpoint = db.tables["product_intel_feed_checkpoints"][0]
    assert checkpoint["next_page"] == 1, "the unsaved page must not be skipped"


@pytest.mark.parametrize("is_own", [True, False], ids=["own-store", "competitor"])
def test_a_product_that_moves_across_pages_does_not_trigger_a_reset(monkeypatch, is_own):
    """Distinct ids, not summed rows: one overlap is still one product."""
    db = _db(is_own, baseline_records=500)

    _run(
        monkeypatch,
        db,
        is_own=is_own,
        start=0,
        count=250,
        status="partial",
        stop_after_read=False,
        save_cursor={"next_page": 2, "pages_read": 1, "products_read": 250, "refused": False},
    )

    db.tables["product_intel_scans"].append(_scan("scan-2"))
    db.tables["product_intel_scan_jobs"] = [_job("j2", "scan-2")]
    db.tables["product_intel_store_scans"].append(_store_scan("scan-2"))

    def fake_read_feed(_client, _store, **kwargs):
        assert int(kwargs["start_page"]) == 2
        kwargs["checkpoint"](
            {"next_page": 3, "pages_read": 1, "products_read": 250, "refused": False}
        )
        # Page 2 starts with the last product of page 1: Shopify pagination can
        # shift a product across a page boundary.
        return _page_result(is_own, 249, 250, status="complete")

    monkeypatch.setattr(worker, "PoliteHttp", lambda **_kwargs: _FakeClient())
    monkeypatch.setattr(worker.shopify, "read_feed", fake_read_feed)
    worker.process_job("j2", "worker-1", db=db)

    row = _scan_row(db, "scan-2")
    assert row["status"] == "complete", row
    assert "earlier pages were not saved" not in str(row.get("note") or "")
    assert db.tables["product_intel_feed_checkpoints"] == []
    assert len(_stored_products(db, is_own)) == 499


@pytest.mark.parametrize("is_own", [True, False], ids=["own-store", "competitor"])
def test_a_resume_over_1000_stored_products_still_completes(monkeypatch, is_own):
    """1,800 earlier products must all be seen, past PostgREST's 1,000-row cap."""
    db = _db(
        is_own,
        baseline_records=1801,
        checkpoint=_checkpoint(
            next_page=9,
            pages_read_total=8,
            products_read_total=1800,
            contributing_scan_ids=["scan-0"],
        ),
        capped=True,
    )
    table = "product_intel_own_products" if is_own else "product_intel_offers"
    db.tables[table] = [_stored_row(is_own, index) for index in range(1800)]
    if is_own:
        # The assembled count for our catalogue reads variants, so the earlier
        # run must have stored those too.
        db.tables["product_intel_own_variants"] = [
            {
                "id": f"ov{index:05d}",
                "external_variant_id": f"pv{index}",
                "scan_id": "scan-0",
            }
            for index in range(1800)
        ]

    _run(
        monkeypatch,
        db,
        is_own=is_own,
        start=9000,
        count=1,
        status="complete",
        stop_after_read=False,
        save_cursor={"next_page": 10, "pages_read": 1, "products_read": 1, "refused": False},
    )

    row = _scan_row(db, "scan-1")
    assert row["status"] == "complete", row
    assert "earlier pages were not saved" not in str(row.get("note") or "")
    assert db.tables["product_intel_feed_checkpoints"] == []
    assert db.capped_reads == 0, "the coverage read must be paginated"


def test_a_resumed_competitor_finished_via_brightdata_completes(monkeypatch):
    """BD pages are transport only: coverage and drift measure the same rows."""
    db = _db(
        False,
        baseline_records=1801,
        checkpoint=_checkpoint(
            next_page=9,
            pages_read_total=8,
            products_read_total=1800,
            contributing_scan_ids=["scan-0"],
        ),
        capped=True,
    )
    db.tables["product_intel_offers"] = [
        _stored_row(False, index) for index in range(1800)
    ]

    _run(
        monkeypatch,
        db,
        is_own=False,
        start=9000,
        count=1,
        status="complete",
        stop_after_read=False,
        save_cursor={"next_page": 10, "pages_read": 1, "products_read": 1, "refused": False},
        retrieval={
            "pages_by_method": {"brightdata_fallback": 1},
            "credits_reserved": 1,
            "budget_remaining": 4499,
            "monthly_ceiling": 4500,
        },
    )

    row = _scan_row(db, "scan-1")
    assert row["status"] == "complete", row
    assert "earlier pages were not saved" not in str(row.get("note") or "")
    assert db.tables["product_intel_feed_checkpoints"] == []
    assert db.capped_reads == 0
    details = db.tables["product_intel_scan_jobs"][0].get("details") or {}
    assert details["brightdata"]["credits_reserved"] == 1


def test_a_failed_rollback_is_logged_and_the_next_complete_resets(monkeypatch, caplog):
    """If the cursor rollback fails, the coverage check is the backstop."""
    db = _db(False, baseline_records=1)
    real_save = worker.feed_checkpoints.save
    real_upsert = worker.repo.upsert_offers_bulk
    calls = {"save": 0}

    def flaky_save(*args, **kwargs):
        calls["save"] += 1
        if calls["save"] == 1:
            return real_save(*args, **kwargs)
        return False

    def boom(*_args, **_kwargs):
        raise RuntimeError("database refused the write")

    monkeypatch.setattr(worker.feed_checkpoints, "save", flaky_save)
    monkeypatch.setattr(worker.repo, "upsert_offers_bulk", boom)

    with caplog.at_level(logging.ERROR, logger="product_intel.worker"):
        _run(
            monkeypatch,
            db,
            is_own=False,
            start=0,
            count=PAGE,
            status="partial",
            stop_after_read=False,
            save_cursor={"next_page": 2, "pages_read": 1, "products_read": PAGE, "refused": False},
        )

    assert any(
        "could not roll back the feed cursor" in record.getMessage()
        for record in caplog.records
    ), caplog.text
    checkpoint = db.tables["product_intel_feed_checkpoints"][0]
    assert checkpoint["next_page"] == 2, "the failed rollback leaves the cursor ahead"

    # The next Complete sees the missing page and resets the cursor itself.
    monkeypatch.setattr(worker.feed_checkpoints, "save", real_save)
    monkeypatch.setattr(worker.repo, "upsert_offers_bulk", real_upsert)
    db.tables["product_intel_scans"].append(_scan("scan-2"))
    db.tables["product_intel_scan_jobs"] = [_job("j2", "scan-2")]
    db.tables["product_intel_store_scans"].append(_store_scan("scan-2"))

    def fake_read_feed(_client, _store, **kwargs):
        kwargs["checkpoint"](
            {"next_page": 3, "pages_read": 1, "products_read": 1, "refused": False}
        )
        return _page_result(False, PAGE, 1, status="complete")

    monkeypatch.setattr(worker, "PoliteHttp", lambda **_kwargs: _FakeClient())
    monkeypatch.setattr(worker.shopify, "read_feed", fake_read_feed)
    worker.process_job("j2", "worker-1", db=db)

    row = _scan_row(db, "scan-2")
    assert row["status"] == "partial"
    assert "earlier pages were not saved" in str(row.get("note") or "")
    assert db.tables["product_intel_feed_checkpoints"][0]["next_page"] == 1


def test_extraction_result_serialization_excludes_the_cursor_hooks():
    result = ExtractionResult(store_domain="shop1.lk", route="shopify_feed")
    result.checkpoint_rollback = lambda: None
    result.checkpoint_resume_from = 4

    payload = result.as_dict()

    json.dumps(payload)
    assert "checkpoint_rollback" not in payload
    assert "checkpoint_resume_from" not in payload


def test_the_persistence_note_counts_what_was_saved(monkeypatch):
    """The old note said "observed rows are kept" even when zero were written."""
    db = _db(False, baseline_records=PAGE + 1)
    result = _page_result(False, 0, PAGE, status="partial")
    result.notes = ["stopped after page 1"]

    monkeypatch.setattr(worker, "dispatch_extraction", lambda *_a, **_k: result)
    monkeypatch.setattr(
        worker,
        "handle_result",
        lambda **_kwargs: {
            "offers": 200,
            "own_products": 0,
            "own_variants": 0,
            "events": 0,
            "matches": 0,
            "missing": 0,
            "stopped_mid_write": True,
            "timings": {},
        },
    )

    worker.process_job("j1", "worker-1", db=db)

    note = str(_scan_row(db, "scan-1").get("note") or "")
    assert "observed rows are kept" not in note
    assert "200" in note and str(PAGE) in note, "the note must say what was saved of what was read"
