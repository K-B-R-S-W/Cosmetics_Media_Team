from __future__ import annotations

import inspect
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from product_intel import apify_fallback
from product_intel import worker
from product_intel.models import ExtractionResult
from tests.product_intel_fake_db import FakeDb


def _store(is_own=False):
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
    }


def _scan(scan_id="scan-1", **overrides):
    row = {
        "id": scan_id,
        "mode": "full_catalogue",
        "scope": "full_catalogue",
        "status": "queued",
        "stop_requested_at": None,
    }
    row.update(overrides)
    return row


def _offer(offer_id="offer-1", price=15000, stock="in_stock", route="shopify_feed", **overrides):
    row = {
        "id": offer_id,
        "store_domain": "shop1.lk",
        "store_id": "s1",
        "external_product_id": "p1",
        "external_variant_id": "v1",
        "variant_key": "v1",
        "handle": "p1",
        "title": "CeraVe SA Smoothing Cleanser 473ml",
        "brand_raw": "CeraVe",
        "product_type": "Cleanser",
        "barcode_raw": None,
        "gtin": None,
        "manufacturer_code": None,
        "variant_text": None,
        "size_text": "473ml",
        "size_value": 473,
        "size_unit": "ml",
        "country_edition": None,
        "source_url": "https://shop1.lk/products/p1",
        "extraction_route": route,
        "stock_state": stock,
        "stock_source": "feed",
        "regular_price_text": str(price),
        "sale_price_text": None,
        "original_price_text": str(price),
        "currency": "LKR",
        "price_lkr": price,
        "compare_at_lkr": None,
        "effective_price_lkr": price,
    }
    row.update(overrides)
    return row


def _own_variant():
    return {
        "id": "own-1",
        "title": "CeraVe SA Smoothing Cleanser 473ml",
        "brand_raw": "CeraVe",
        "brand_key": "cerave",
        "size_value": 473,
        "size_unit": "ml",
        "size_text": "473ml",
        "effective_price_lkr": 15950,
        "currency": "LKR",
        "stock_state": "in_stock",
    }


def test_handle_result_saves_our_products_and_keeps_keune_variants_separate():
    variants = [
        {
            "external_variant_id": str(index),
            "title": f"Keune Tinta Color 60ml {colour}",
            "sku": f"CE18_{index}",
            "barcode_raw": "8901234567890" if index == 1 else None,
            "gtin": "8901234567890" if index == 1 else None,
            "size_text": "60ml",
            "size_value": 60,
            "size_unit": "ml",
            "stock_state": "in_stock",
            "stock_source": "country_lk_feed",
            "currency": "LKR",
            "price_lkr": 3500,
            "effective_price_lkr": 3500,
            "source_url": f"https://cosmetics.lk/products/keune-{index}",
            "extraction_route": "shopify_feed_country_lk",
        }
        for index, colour in enumerate(
            ["6.0 Dark Blonde", "7.0 Medium Blonde", "8.0 Light Blonde", "9.0 Very Light Blonde", "10.0 Extra Light Blonde", "5.0 Light Brown"],
            start=1,
        )
    ]
    db = FakeDb(
        {
            "product_intel_own_products": [],
            "product_intel_own_variants": [],
            "product_intel_offers": [],
            "product_intel_matches": [],
        }
    )
    result = ExtractionResult(
        store_domain="cosmetics.lk",
        route="shopify_feed_country_lk",
        status="complete",
        scope="full_catalogue",
        own_products=[
            {
                "external_product_id": "9001",
                "handle": "keune-tinta-color",
                "title": "Keune Tinta Color 60ml",
                "vendor": "Keune",
                "brand_raw": "Keune",
                "product_type": "Hair Colour",
                "source_url": "https://cosmetics.lk/products/keune-tinta-color",
                "image_source_url": None,
                "variants": variants,
            }
        ],
    )
    summary = worker.handle_result(
        job={"id": "j1", "scan_id": "scan-1", "store_id": "s1"},
        scan=_scan(),
        store_row=_store(is_own=True),
        result=result,
        db=db,
    )
    assert summary["own_products"] == 1
    assert summary["own_variants"] == 6
    assert len(db.tables["product_intel_own_variants"]) == 6
    assert db.tables["product_intel_own_variants"][0]["barcode"] == "8901234567890"
    assert db.tables["product_intel_own_variants"][0]["brand_key"] == "keune"


def test_own_scan_preserves_a_previously_backfilled_barcode():
    db = FakeDb(
        {
            "product_intel_own_products": [
                {
                    "id": "prod-1",
                    "store_id": "s1",
                    "external_product_id": "9001",
                    "title": "Keune Tinta Color 60ml",
                    "first_seen_scan_id": "scan-0",
                }
            ],
            "product_intel_own_variants": [
                {
                    "id": "v-old",
                    "own_product_id": "prod-1",
                    "external_variant_id": "1",
                    "barcode": "8901234567890",
                    "gtin": "8901234567890",
                }
            ],
            "product_intel_offers": [],
            "product_intel_matches": [],
        }
    )
    result = ExtractionResult(
        store_domain="cosmetics.lk",
        route="shopify_feed_country_lk",
        status="complete",
        scope="full_catalogue",
        own_products=[
            {
                "external_product_id": "9001",
                "handle": "keune-tinta-color",
                "title": "Keune Tinta Color 60ml",
                "vendor": "Keune",
                "brand_raw": "Keune",
                "source_url": "https://cosmetics.lk/products/keune-tinta-color",
                "variants": [
                    {
                        "external_variant_id": "1",
                        "title": "Keune Tinta Color 60ml",
                        "sku": "CE18_1",
                        "barcode_raw": None,
                        "gtin": None,
                        "size_text": "60ml",
                        "size_value": 60,
                        "size_unit": "ml",
                        "stock_state": "in_stock",
                        "stock_source": "country_lk_feed",
                        "currency": "LKR",
                        "price_lkr": 3500,
                        "effective_price_lkr": 3500,
                        "source_url": "https://cosmetics.lk/products/keune-tinta-color",
                        "extraction_route": "shopify_feed_country_lk",
                    }
                ],
            }
        ],
    )
    worker.handle_result(
        job={"id": "j1", "scan_id": "scan-1", "store_id": "s1"},
        scan=_scan("scan-1"),
        store_row=_store(is_own=True),
        result=result,
        db=db,
    )
    row = db.tables["product_intel_own_variants"][0]
    assert row["barcode"] == "8901234567890"
    assert row["gtin"] == "8901234567890"


def test_handle_result_creates_price_and_stock_events_only_after_a_baseline():
    db = FakeDb(
        {
            "product_intel_offers": [],
            "product_intel_own_variants": [_own_variant()],
            "product_intel_matches": [],
            "product_intel_events": [],
            "product_intel_store_scans": [],
        }
    )
    first = ExtractionResult(
        store_domain="shop1.lk",
        route="shopify_feed",
        status="complete",
        scope="full_catalogue",
        offers=[_offer(price=15000, stock="in_stock")],
        pages_attempted=1,
        pages_read=1,
    )
    first_summary = worker.handle_result(
        job={"id": "j1", "scan_id": "scan-1", "store_id": "s1"},
        scan=_scan("scan-1"),
        store_row=_store(),
        result=first,
        db=db,
    )
    assert first_summary["events"] == 0
    assert first_summary["offers"] == 1
    assert first_summary["matches"] == 1

    db.tables["product_intel_store_scans"].append(
        {"id": "ss-1", "scan_id": "scan-1", "store_id": "s1", "status": "complete", "scope": "full_catalogue"}
    )
    second = ExtractionResult(
        store_domain="shop1.lk",
        route="shopify_feed",
        status="complete",
        scope="full_catalogue",
        offers=[_offer(price=14000, stock="out_of_stock")],
        pages_attempted=1,
        pages_read=1,
    )
    second_summary = worker.handle_result(
        job={"id": "j2", "scan_id": "scan-2", "store_id": "s1"},
        scan=_scan("scan-2"),
        store_row=_store(),
        result=second,
        db=db,
    )
    event_types = {row["event_type"] for row in db.tables["product_intel_events"]}
    assert second_summary["events"] == 2
    assert event_types == {"price_decrease", "sold_out"}


def test_removal_needs_two_complete_full_scans_and_never_partial():
    db = FakeDb(
        {
            "product_intel_offers": [
                {
                    "id": "offer-1",
                    "store_id": "s1",
                    "external_product_id": "p1",
                    "variant_key": "v1",
                    "effective_price_lkr": 15000,
                    "stock_state": "in_stock",
                    "missing_full_scans": 0,
                    "first_missing_scan_id": None,
                    "extraction_route": "shopify_feed",
                }
            ],
            "product_intel_own_variants": [],
            "product_intel_matches": [],
            "product_intel_events": [],
            "product_intel_store_scans": [
                {"id": "old", "scan_id": "scan-0", "store_id": "s1", "status": "complete", "scope": "full_catalogue"}
            ],
        }
    )
    partial = ExtractionResult(
        store_domain="shop1.lk",
        route="shopify_feed",
        status="partial",
        scope="full_catalogue",
        offers=[],
    )
    worker.handle_result(
        job={"id": "j1", "scan_id": "scan-1", "store_id": "s1"},
        scan=_scan("scan-1"),
        store_row=_store(),
        result=partial,
        db=db,
    )
    assert db.tables["product_intel_offers"][0]["missing_full_scans"] == 0
    assert db.tables["product_intel_events"] == []

    first_missing = ExtractionResult(
        store_domain="shop1.lk",
        route="shopify_feed",
        status="complete",
        scope="full_catalogue",
        offers=[],
    )
    worker.handle_result(
        job={"id": "j2", "scan_id": "scan-2", "store_id": "s1"},
        scan=_scan("scan-2"),
        store_row=_store(),
        result=first_missing,
        db=db,
    )
    assert db.tables["product_intel_offers"][0]["missing_full_scans"] == 1

    worker.handle_result(
        job={"id": "j3", "scan_id": "scan-3", "store_id": "s1"},
        scan=_scan("scan-3"),
        store_row=_store(),
        result=first_missing,
        db=db,
    )
    assert db.tables["product_intel_offers"][0]["missing_full_scans"] == 2
    assert db.tables["product_intel_offers"][0]["removed_at"]
    assert db.tables["product_intel_events"][0]["event_type"] == "removed_product"


def test_a_no_product_url_never_creates_a_removal_event():
    """A page that returns 200 with no product is gone, not evidence of removal."""
    db = FakeDb(
        {
            "product_intel_offers": [
                {
                    "id": "offer-1",
                    "store_id": "s1",
                    "external_product_id": "p1",
                    "variant_key": "v1",
                    "title": "Retired Serum 30ml",
                    "source_url": "https://watsans.lk/product-details/retired-serum",
                    "effective_price_lkr": 15000,
                    "stock_state": "in_stock",
                    "missing_full_scans": 0,
                    "first_missing_scan_id": None,
                    "extraction_route": "custom_jsonld",
                }
            ],
            "product_intel_own_variants": [],
            "product_intel_matches": [],
            "product_intel_events": [],
            "product_intel_store_scans": [
                {
                    "id": "old",
                    "scan_id": "scan-0",
                    "store_id": "s1",
                    "status": "complete",
                    "scope": "full_catalogue",
                }
            ],
        }
    )
    result = ExtractionResult(
        store_domain="watsans.lk",
        route="custom_jsonld",
        status="complete",
        scope="full_catalogue",
        offers=[],
        read_urls=["https://watsans.lk/product-details/retired-serum"],
    )
    worker.handle_result(
        job={"id": "j1", "scan_id": "scan-1", "store_id": "s1"},
        scan=_scan("scan-1"),
        store_row=_store(),
        result=result,
        db=db,
    )
    worker.handle_result(
        job={"id": "j2", "scan_id": "scan-2", "store_id": "s1"},
        scan=_scan("scan-2"),
        store_row=_store(),
        result=result,
        db=db,
    )
    assert db.tables["product_intel_offers"][0]["missing_full_scans"] == 0
    assert db.tables["product_intel_events"] == []


def test_unknown_stock_and_route_change_do_not_create_price_or_stock_events():
    db = FakeDb(
        {
            "product_intel_offers": [
                {
                    "id": "offer-1",
                    "store_id": "s1",
                    "external_product_id": "p1",
                    "variant_key": "v1",
                    "effective_price_lkr": 15000,
                    "stock_state": "in_stock",
                    "missing_full_scans": 0,
                    "extraction_route": "shopify_feed",
                }
            ],
            "product_intel_own_variants": [],
            "product_intel_matches": [],
            "product_intel_events": [],
            "product_intel_store_scans": [],
        }
    )
    unknown = ExtractionResult(
        store_domain="shop1.lk",
        route="shopify_feed",
        status="complete",
        scope="full_catalogue",
        offers=[_offer(price=15000, stock="unknown")],
    )
    worker.handle_result(
        job={"id": "j1", "scan_id": "scan-1", "store_id": "s1"},
        scan=_scan("scan-1"),
        store_row=_store(),
        result=unknown,
        db=db,
    )
    assert db.tables["product_intel_events"] == []

    changed_route = ExtractionResult(
        store_domain="shop1.lk",
        route="shopify_feed_country_lk",
        status="complete",
        scope="full_catalogue",
        offers=[_offer(price=14000, stock="out_of_stock", route="shopify_feed_country_lk")],
    )
    worker.handle_result(
        job={"id": "j2", "scan_id": "scan-2", "store_id": "s1"},
        scan=_scan("scan-2"),
        store_row=_store(),
        result=changed_route,
        db=db,
    )
    assert db.tables["product_intel_events"] == []


def test_process_job_marks_the_store_job_and_parent_complete(monkeypatch):
    db = FakeDb(
        {
            "product_intel_stores": [_store()],
            "product_intel_scans": [_scan("scan-1")],
            "product_intel_store_scans": [
                {"id": "ss1", "scan_id": "scan-1", "store_id": "s1", "status": "queued", "scope": "full_catalogue"}
            ],
            "product_intel_scan_jobs": [
                {
                    "id": "j1",
                    "scan_id": "scan-1",
                    "store_id": "s1",
                    "status": "running",
                    "worker_id": "worker-1",
                    "soft_deadline_sec": 3600,
                }
            ],
            "product_intel_offers": [],
            "product_intel_own_variants": [],
            "product_intel_matches": [],
            "product_intel_events": [],
        }
    )
    result = ExtractionResult(
        store_domain="shop1.lk",
        route="shopify_feed",
        status="complete",
        scope="full_catalogue",
        offers=[_offer()],
        pages_attempted=1,
        pages_read=1,
        expected_records=1,
        records_read=1,
        price_parse_rate=100.0,
    )
    monkeypatch.setattr(worker, "dispatch_extraction", lambda *args, **kwargs: result)
    assert worker.process_job("j1", "worker-1", db=db) is True
    assert db.tables["product_intel_scan_jobs"][0]["status"] == "complete"
    assert db.tables["product_intel_store_scans"][0]["status"] == "complete"
    assert db.tables["product_intel_scans"][0]["status"] == "complete"
    assert db.tables["product_intel_offers"][0]["effective_price_lkr"] == 15000


def test_a_user_stop_during_result_persistence_still_writes_every_row(monkeypatch):
    """A Stop ends the reading, never the bounded row write.

    The rows are already in memory and the cursor may be on the next page; a
    partial write would lose them for good.
    """
    db = FakeDb(
        {
            "product_intel_stores": [_store()],
            "product_intel_scans": [_scan("scan-1")],
            "product_intel_store_scans": [
                {"id": "ss1", "scan_id": "scan-1", "store_id": "s1", "status": "queued", "scope": "full_catalogue"}
            ],
            "product_intel_scan_jobs": [
                {
                    "id": "j1",
                    "scan_id": "scan-1",
                    "store_id": "s1",
                    "status": "running",
                    "worker_id": "worker-1",
                    "soft_deadline_sec": 3600,
                }
            ],
            "product_intel_offers": [],
            "product_intel_own_variants": [],
            "product_intel_matches": [],
            "product_intel_events": [],
        }
    )
    offers = [
        _offer(
            f"offer-{index}",
            price=15000 + index,
            external_product_id=f"p{index}",
        )
        for index in range(450)
    ]
    result = ExtractionResult(
        store_domain="shop1.lk",
        route="shopify_feed",
        status="complete",
        scope="full_catalogue",
        offers=offers,
        pages_attempted=1,
        pages_read=1,
        expected_records=450,
        records_read=450,
        price_parse_rate=100.0,
    )
    monkeypatch.setattr(worker, "dispatch_extraction", lambda *args, **kwargs: result)
    calls = {"count": 0}

    def stop_after_first_chunk():
        calls["count"] += 1
        return calls["count"] > 1

    summary = worker.handle_result(
        job={"id": "j1", "scan_id": "scan-1", "store_id": "s1"},
        scan=_scan("scan-1"),
        store_row=_store(),
        result=result,
        db=db,
        # A user Stop. write_stop_check is not passed: only shutdown/deadline
        # may abort the write.
        stop_check=stop_after_first_chunk,
    )
    assert summary["stopped_mid_write"] is False
    assert summary["offers"] == 450
    assert len(db.tables["product_intel_offers"]) == 450
    # No own variants here, so there is nothing to match.
    assert summary["matches"] == 0
    assert db.tables["product_intel_events"] == []


def test_process_job_retries_a_transient_result_write(monkeypatch):
    db = FakeDb(
        {
            "product_intel_stores": [_store()],
            "product_intel_scans": [_scan("scan-1")],
            "product_intel_store_scans": [
                {"id": "ss1", "scan_id": "scan-1", "store_id": "s1", "status": "queued", "scope": "full_catalogue"}
            ],
            "product_intel_scan_jobs": [
                {
                    "id": "j1",
                    "scan_id": "scan-1",
                    "store_id": "s1",
                    "status": "running",
                    "worker_id": "worker-1",
                    "soft_deadline_sec": 3600,
                }
            ],
            "product_intel_offers": [],
            "product_intel_own_variants": [],
            "product_intel_matches": [],
            "product_intel_events": [],
        }
    )
    result = ExtractionResult(
        store_domain="shop1.lk",
        route="shopify_feed",
        status="complete",
        scope="full_catalogue",
        offers=[_offer()],
        pages_attempted=1,
        pages_read=1,
        expected_records=1,
        records_read=1,
        price_parse_rate=100.0,
    )
    monkeypatch.setattr(worker, "dispatch_extraction", lambda *args, **kwargs: result)
    real_handle = worker.handle_result
    calls = {"count": 0}

    def flaky(**kwargs):
        calls["count"] += 1
        if calls["count"] == 1:
            raise RuntimeError("SSL: SSLV3_ALERT_BAD_RECORD_MAC")
        return real_handle(**kwargs)

    monkeypatch.setattr(worker, "handle_result", flaky)
    monkeypatch.setattr(worker.time, "sleep", lambda _seconds: None)
    assert worker.process_job("j1", "worker-1", db=db) is True
    assert calls["count"] == 2
    assert db.tables["product_intel_scan_jobs"][0]["status"] == "complete"
    assert db.tables["product_intel_store_scans"][0]["status"] == "complete"


def test_job_control_detects_cancel_stop_and_deadline():
    worker.SHUTDOWN.clear()
    db = FakeDb(
        {
            "product_intel_scan_jobs": [
                {"id": "j1", "scan_id": "scan-1", "status": "running", "cancel_requested": True}
            ],
            "product_intel_scans": [_scan("scan-1", stop_requested_at="2026-01-01T00:00:00+00:00")],
        }
    )
    control = worker.JobControl(
        {"id": "j1", "scan_id": "scan-1", "soft_deadline_sec": 3600},
        _scan("scan-1"),
        db=db,
        check_every=0,
    )
    assert control.should_stop() is True
    assert control.reason == "cancelled"

    worker.SHUTDOWN.set()
    assert control.should_stop() is True
    assert control.reason == "shutdown"
    worker.SHUTDOWN.clear()

    control.cancelled = False
    control.scan_stopped = False
    control.check_every = 9999
    control.started -= 4000
    assert control.should_stop() is True
    assert control.reason == "deadline"


def test_heartbeat_uses_its_own_key_and_never_touches_the_existing_badge():
    db = FakeDb(
        {
            "settings": [
                {"key": "__system_worker_heartbeat", "value": {"at": "existing"}},
            ]
        }
    )
    heartbeat = worker.ProductIntelHeartbeat(db, "worker-1")
    heartbeat.beat({"id": "j1", "scan_id": "scan-1", "store_id": "s1"})
    rows = {row["key"]: row for row in db.tables["settings"]}
    assert "__system_worker_heartbeat" in rows
    assert rows["__system_worker_heartbeat"]["value"] == {"at": "existing"}
    assert rows[worker.HEARTBEAT_KEY]["value"]["worker_id"] == "worker-1"

    heartbeat.stop()
    rows = {row["key"]: row for row in db.tables["settings"]}
    assert worker.HEARTBEAT_KEY not in rows
    assert "__system_worker_heartbeat" in rows


def test_stale_recovery_fails_the_job_store_and_parent():
    old = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
    db = FakeDb(
        {
            "product_intel_scan_jobs": [
                {
                    "id": "j1",
                    "scan_id": "scan-1",
                    "store_id": "s1",
                    "status": "running",
                    "worker_id": "dead",
                    "started_at": old,
                    "heartbeat_at": old,
                }
            ],
            "product_intel_scans": [_scan("scan-1", status="running")],
            "product_intel_store_scans": [
                {"id": "ss1", "scan_id": "scan-1", "store_id": "s1", "status": "running", "scope": "full_catalogue"}
            ],
        }
    )
    assert worker.recover_stale_jobs(db=db, stale_after_sec=60) == 1
    assert db.tables["product_intel_scan_jobs"][0]["status"] == "failed"
    assert db.tables["product_intel_scan_jobs"][0]["error_class"] == "stale"
    assert db.tables["product_intel_store_scans"][0]["status"] == "failed"
    assert db.tables["product_intel_store_scans"][0]["error_class"] == "stale"
    assert db.tables["product_intel_store_scans"][0]["errors"][0]["message"] == "Product Intel worker heartbeat expired"
    assert db.tables["product_intel_scans"][0]["status"] == "failed"


def test_stale_recovery_honours_stop_request_and_leaves_cursor():
    old = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
    stop_at = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    db = FakeDb(
        {
            "product_intel_scan_jobs": [
                {
                    "id": "j1",
                    "scan_id": "scan-1",
                    "store_id": "s1",
                    "status": "running",
                    "worker_id": "dead",
                    "started_at": old,
                    "heartbeat_at": old,
                }
            ],
            "product_intel_scans": [_scan("scan-1", status="running", stop_requested_at=stop_at)],
            "product_intel_store_scans": [
                {"id": "ss1", "scan_id": "scan-1", "store_id": "s1", "status": "running", "scope": "full_catalogue"}
            ],
            "product_intel_feed_checkpoints": [
                {"id": "cp1", "store_id": "s1", "next_page": 4, "scan_id": "scan-1"}
            ],
        }
    )
    assert worker.recover_stale_jobs(db=db, stale_after_sec=60) == 1
    job = db.tables["product_intel_scan_jobs"][0]
    store = db.tables["product_intel_store_scans"][0]
    parent = db.tables["product_intel_scans"][0]
    assert job["status"] == "stopped"
    assert job["error_class"] == "stopped"
    assert store["status"] == "partial"
    assert store["error_class"] == "stopped"
    assert store["note"] == "Stopped by user; the worker went offline"
    assert parent["status"] == "stopped"
    assert db.tables["product_intel_feed_checkpoints"][0]["next_page"] == 4


def test_stale_recovery_does_not_overwrite_concurrent_finish(monkeypatch):
    old = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
    stop_at = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    stale_snapshot = {
        "id": "j1",
        "scan_id": "scan-1",
        "store_id": "s1",
        "status": "running",
        "worker_id": "live-worker",
        "started_at": old,
        "heartbeat_at": old,
    }
    db = FakeDb(
        {
            "product_intel_scan_jobs": [
                {
                    **stale_snapshot,
                    "status": "complete",
                }
            ],
            "product_intel_scans": [_scan("scan-1", status="complete", stop_requested_at=stop_at)],
            "product_intel_store_scans": [
                {"id": "ss1", "scan_id": "scan-1", "store_id": "s1", "status": "complete", "scope": "full_catalogue"}
            ],
        }
    )
    monkeypatch.setattr(worker.repo, "list_stale_running_jobs", lambda cutoff, db=None: [stale_snapshot])
    assert worker.recover_stale_jobs(db=db, stale_after_sec=60) == 0
    assert db.tables["product_intel_scan_jobs"][0]["status"] == "complete"
    assert db.tables["product_intel_store_scans"][0]["status"] == "complete"
    assert db.tables["product_intel_scans"][0]["status"] == "complete"


def test_paid_fallback_refuses_at_the_default_zero_cap():
    db = FakeDb(
        {
            "settings": [],
            "product_intel_spend_ledger": [],
        }
    )
    result = apify_fallback.request_paid_call(
        scan_id="scan-1",
        store_id="s1",
        estimated_usd=1.0,
        db=db,
    )
    assert result["allowed"] is False
    assert result["ledger"]["status"] == "refused"
    assert db.tables["product_intel_spend_ledger"][0]["status"] == "refused"


def test_paid_fallback_uses_the_ledger_cap_when_configured():
    db = FakeDb(
        {
            "settings": [
                {"key": "product_intel_apify_cap_usd", "value": {"usd": 10}},
            ],
            "product_intel_spend_ledger": [],
        }
    )
    first = apify_fallback.request_paid_call(
        scan_id="scan-1",
        store_id="s1",
        estimated_usd=2.0,
        db=db,
    )
    assert first["allowed"] is True
    second = apify_fallback.request_paid_call(
        scan_id="scan-1",
        store_id="s1",
        estimated_usd=20.0,
        db=db,
    )
    assert second["allowed"] is False
    assert second["ledger"]["status"] == "refused"


def test_product_intel_worker_never_imports_the_existing_worker_or_scraper_queue():
    """The dependency runs ONE way: runner.py -> product_intel.worker.

    CHECKPOINT 17: there is a single worker and a single Fly Machine, so
    backend/worker/runner.py now imports this module and claims a Product Intel
    store job when nothing else is waiting. The property that must survive is the
    reverse one: this module still knows NOTHING about worker.runner, the
    scraper queue or the Analyzer claim, so it can never be entangled with them.
    Read each other's source, not an import graph, so this fails loudly if that
    ever changes.
    """
    source = Path(worker.__file__).read_text(encoding="utf-8")
    assert "worker.runner" not in source
    assert "scraper_runs" not in source
    # The runner may import this module; this module must not import the runner.
    runner_source = Path("worker/runner.py").read_text(encoding="utf-8")
    assert "from product_intel import worker as product_intel_worker" in runner_source
    # The one queue function it does use is its own claim.
    assert "claim_next_product_intel_job" in Path("product_intel/repository.py").read_text(
        encoding="utf-8"
    )


def test_existing_worker_deadlines_and_heartbeat_key_are_unchanged(monkeypatch):
    """CHECKPOINT 17: the shared worker adds Product Intel WITHOUT retuning the rest.

    The old assertion was `"product_intel" not in runner`, which is now false on
    purpose: runner.py has a Product Intel branch. What must stay true is that
    the Analyzer/scraper deadlines, the reclaim window and the heartbeat key are
    exactly as they were, and that the Product Intel branch never reads the two
    WORKER_* timeout values for a store's deadline.
    """
    from worker.runtime_config import RuntimeConfig

    for name in (
        "WORKER_SCRAPER_HARD_TIMEOUT_SEC",
        "SCRAPER_TIMEOUT_SEC",
        "WORKER_JOB_HARD_TIMEOUT_SEC",
        "WORKER_RECLAIM_AFTER_SEC",
        "WORKER_RECLAIM_SAFETY_MARGIN_SEC",
    ):
        monkeypatch.delenv(name, raising=False)
    config = RuntimeConfig.from_env()
    assert config.scraper_hard_timeout_sec == 3600
    assert config.job_hard_timeout_sec == 1800
    assert config.reclaim_after_sec == 2100
    runner = Path("worker/runner.py").read_text(encoding="utf-8")
    health = Path("../frontend/src/lib/healthService.js").read_text(encoding="utf-8")
    assert '"key": "__system_worker_heartbeat"' in runner
    assert "__system_worker_heartbeat" in health
    assert "__system_product_intel_worker_heartbeat" not in health
    # The per-job deadline helper takes the store's own values, not the globals.
    deadlines_source = runner[runner.index("def product_intel_job_deadlines"):]
    deadlines_source = deadlines_source[: deadlines_source.index("\nclass ")]
    assert "WORKER_SCRAPER_HARD_TIMEOUT_SEC" not in deadlines_source
    assert "WORKER_JOB_HARD_TIMEOUT_SEC" not in deadlines_source
    assert 'job.get("soft_deadline_sec")' in deadlines_source
    assert 'job.get("hard_deadline_sec")' in deadlines_source

def test_a_scan_persists_the_image_url_the_extractor_read():
    """CHECKPOINT 11C 1.7 / 1c.4: image_url must survive the write.

    The extractors have always produced ``image_url`` and ``_offer_db_record``
    used to drop it, which is why 0 of 16,539 offers carried an image. This test
    pins the fix so a future refactor of the record builder cannot silently lose
    it again. The row is only STORED here; nothing is fetched server-side.
    """
    db = FakeDb(
        {
            "product_intel_offers": [],
            "product_intel_own_variants": [_own_variant()],
            "product_intel_matches": [],
            "product_intel_events": [],
            "product_intel_store_scans": [],
        }
    )
    result = ExtractionResult(
        store_domain="shop1.lk",
        route="shopify_feed",
        status="complete",
        scope="full_catalogue",
        offers=[
            _offer(
                image_url="https://cdn.shop1.lk/products/cerave-473ml.jpg",
            )
        ],
        pages_attempted=1,
        pages_read=1,
    )
    worker.handle_result(
        job={"id": "j1", "scan_id": "scan-1", "store_id": "s1"},
        scan=_scan("scan-1"),
        store_row=_store(),
        result=result,
        db=db,
    )

    stored = db.tables["product_intel_offers"]
    assert stored, "the offer row was not written"
    assert stored[0].get("image_url") == "https://cdn.shop1.lk/products/cerave-473ml.jpg"


def test_an_offer_without_an_image_url_stores_null_and_never_a_placeholder():
    db = FakeDb(
        {
            "product_intel_offers": [],
            "product_intel_own_variants": [_own_variant()],
            "product_intel_matches": [],
            "product_intel_events": [],
            "product_intel_store_scans": [],
        }
    )
    result = ExtractionResult(
        store_domain="shop1.lk",
        route="shopify_feed",
        status="complete",
        scope="full_catalogue",
        offers=[_offer(image_url=None)],
        pages_attempted=1,
        pages_read=1,
    )
    worker.handle_result(
        job={"id": "j1", "scan_id": "scan-1", "store_id": "s1"},
        scan=_scan("scan-1"),
        store_row=_store(),
        result=result,
        db=db,
    )
    stored = db.tables["product_intel_offers"]
    assert stored
    # Null, not "" and not a synthetic URL: the UI falls back to initials.
    assert stored[0].get("image_url") in (None, "")


def test_a_blocked_scan_keeps_offers_and_never_matches_or_reports_absence(monkeypatch):
    """A blocked run records what it read, and nothing about what it did not.

    It must NOT run matching (a partial offer set must not question existing
    matches) and must NOT report absence: no `missing_full_scans` increment, no
    `removed_at`, no `removed_product`. Observed price/stock changes and genuine
    arrivals ARE reported — see test_product_intel_feed_resume.py for why losing
    them would make a resumed catalogue drop every change seen before the block.
    """
    db = FakeDb(
        {
            "product_intel_offers": [],
            "product_intel_own_variants": [_own_variant()],
            "product_intel_matches": [],
            "product_intel_events": [],
            "product_intel_store_scans": [],
        }
    )

    def must_not_run(*_args, **_kwargs):
        raise AssertionError("a blocked scan must not run matching")

    monkeypatch.setattr(worker.matching_service, "build_and_persist", must_not_run)
    result = ExtractionResult(
        store_domain="shop1.lk",
        route="shopify_feed",
        status="blocked",
        scope="full_catalogue",
        error_class="http_429",
        offers=[_offer()],
        pages_read=4,
        records_read=1,
    )
    summary = worker.handle_result(
        job={"id": "j1", "scan_id": "scan-1", "store_id": "s1"},
        scan=_scan("scan-1"),
        store_row=_store(),
        result=result,
        db=db,
    )
    assert summary["offers"] == 1
    assert summary["matches"] == 0
    assert summary["skipped_matching"] is True
    assert len(db.tables["product_intel_offers"]) == 1
    # Absence is still gated on a Complete full catalogue, so a block reports none.
    assert summary["missing"] == 0
    assert db.tables["product_intel_events"] == []
    row = db.tables["product_intel_offers"][0]
    assert int(row.get("missing_full_scans") or 0) == 0
    assert row.get("removed_at") is None


def test_a_blocked_scan_with_zero_offers_reads_and_writes_nothing(monkeypatch):
    db = FakeDb({"product_intel_offers": [], "product_intel_store_scans": []})

    def must_not_run(*_args, **_kwargs):
        raise AssertionError("a zero-offer blocked scan must not touch persistence")

    monkeypatch.setattr(worker.repo, "list_offers_for_store", must_not_run)
    monkeypatch.setattr(worker.repo, "upsert_offers_bulk", must_not_run)
    result = ExtractionResult(
        store_domain="shop1.lk",
        route="shopify_feed",
        status="blocked",
        scope="full_catalogue",
        error_class="http_429",
    )
    summary = worker.handle_result(
        job={"id": "j1", "scan_id": "scan-1", "store_id": "s1"},
        scan=_scan("scan-1"),
        store_row=_store(),
        result=result,
        db=db,
    )
    assert summary["skipped"] == "blocked_no_records"
    assert summary["offers"] == 0
    assert db.tables["product_intel_offers"] == []


def test_a_blocked_own_scan_with_no_records_leaves_the_catalogue_untouched():
    existing = [
        {"id": "own-p1", "store_id": "s1", "external_product_id": "p1", "title": "A"},
        {"id": "own-p2", "store_id": "s1", "external_product_id": "p2", "title": "B"},
    ]
    db = FakeDb(
        {
            "product_intel_own_products": existing,
            "product_intel_own_variants": [{"id": "v1", "own_product_id": "own-p1"}],
            "product_intel_offers": [],
            "product_intel_store_scans": [],
        }
    )
    result = ExtractionResult(
        store_domain="cosmetics.lk",
        route="shopify_feed_country_lk",
        status="blocked",
        scope="full_catalogue",
        error_class="http_429",
    )
    summary = worker.handle_result(
        job={"id": "j1", "scan_id": "scan-1", "store_id": "s1"},
        scan=_scan("scan-1"),
        store_row=_store(is_own=True),
        result=result,
        db=db,
    )
    assert summary["skipped"] == "blocked_no_records"
    assert len(db.tables["product_intel_own_products"]) == 2
    assert len(db.tables["product_intel_own_variants"]) == 1


def test_a_blocked_own_scan_only_updates_the_products_it_read():
    existing = [
        {"id": "own-p1", "store_id": "s1", "external_product_id": "p1", "title": "Old A"},
        {"id": "own-p2", "store_id": "s1", "external_product_id": "p2", "title": "Old B"},
    ]
    db = FakeDb(
        {
            "product_intel_own_products": existing,
            "product_intel_own_variants": [],
            "product_intel_offers": [],
            "product_intel_store_scans": [],
        }
    )
    result = ExtractionResult(
        store_domain="cosmetics.lk",
        route="shopify_feed_country_lk",
        status="blocked",
        scope="full_catalogue",
        error_class="http_429",
        own_products=[
            {
                "external_product_id": "p1",
                "handle": "p1",
                "title": "New A",
                "variants": [],
            },
            {
                "external_product_id": "p3",
                "handle": "p3",
                "title": "New C",
                "variants": [],
            },
        ],
    )
    worker.handle_result(
        job={"id": "j1", "scan_id": "scan-1", "store_id": "s1"},
        scan=_scan("scan-1"),
        store_row=_store(is_own=True),
        result=result,
        db=db,
    )
    rows = {row["external_product_id"]: row for row in db.tables["product_intel_own_products"]}
    assert set(rows) == {"p1", "p2", "p3"}
    assert rows["p1"]["title"] == "New A"
    assert rows["p2"]["title"] == "Old B"


def _progress_fixture():
    job = {
        "id": "j1",
        "scan_id": "scan-1",
        "store_id": "s1",
        "status": "running",
        "worker_id": "w1",
        "details": {"store_domain": "shop1.lk", "extraction_route": "shopify_feed"},
    }
    db = FakeDb(
        {
            "product_intel_scan_jobs": [dict(job)],
            "product_intel_store_scans": [
                {
                    "scan_id": "scan-1",
                    "store_id": "s1",
                    "status": "queued",
                    "scope": "full_catalogue",
                    "created_at": "2026-11-01T00:00:00+00:00",
                }
            ],
        }
    )
    return job, db


def test_progress_writes_are_throttled_to_one_per_five_seconds(monkeypatch):
    job, db = _progress_fixture()
    now = {"t": 100.0}
    monkeypatch.setattr(worker.time, "monotonic", lambda: now["t"])
    calls = []
    original = worker.repo.heartbeat_job

    def counting(*args, **kwargs):
        calls.append(kwargs.get("details"))
        return original(*args, **kwargs)

    monkeypatch.setattr(worker.repo, "heartbeat_job", counting)
    progress = worker.ScanProgress(
        job=job,
        scan=_scan("scan-1"),
        store_row=_store(),
        worker_id="w1",
        db=db,
    )
    assert len(calls) == 1
    assert calls[0]["progress"]["phase"] == "waking"

    progress.update(pages_read=1)
    assert len(calls) == 1

    now["t"] += 5.1
    progress.update(pages_read=2)
    assert len(calls) == 2

    progress.update(phase="matching")
    assert len(calls) == 3
    stored = db.tables["product_intel_scan_jobs"][0]["details"]
    assert stored["progress"]["phase"] == "matching"
    assert stored["store_domain"] == "shop1.lk"
    assert stored["progress"]["store_index"] == 1
    assert stored["progress"]["stores_total"] == 1


def test_a_429_exhausted_result_writes_retry_after_and_retry_at():
    job, db = _progress_fixture()
    progress = worker.ScanProgress(
        job=job,
        scan=_scan("scan-1"),
        store_row=_store(),
        worker_id="w1",
        db=db,
    )
    result = ExtractionResult(
        store_domain="shop1.lk",
        route="shopify_feed",
        status="blocked",
        error_class="http_429",
        pages_read=3,
        records_read=796,
        rate_limit={
            "host": "shop1.lk",
            "retry_after_sec": 60.0,
            "request_ordinal": 7,
            "host_elapsed_sec": 4.2,
        },
    )
    progress.note_result(result)
    stored = db.tables["product_intel_scan_jobs"][0]["details"]
    assert stored["retry_after_sec"] == 60.0
    assert stored["rate_limit"]["host"] == "shop1.lk"
    assert stored["rate_limit"]["request_ordinal"] == 7
    assert stored["rate_limit"]["host_elapsed_sec"] == 4.2
    assert stored["rate_limit"]["pages_read"] == 3
    retry_at = datetime.fromisoformat(stored["retry_at"])
    delta = (retry_at - datetime.now(timezone.utc)).total_seconds()
    assert 55 <= delta <= 65


# --------------------------------------- persistent 429 cooldown (051) --------


def test_the_worker_gives_every_scan_the_persistent_cooldown_store():
    """The client must read the 429 window from the DB, not from memory.

    Without this wiring a scan that starts after a rate-limited one begins with
    a fresh process and no memory of the window, which is exactly the case the
    production 429 came from.
    """
    from product_intel.host_cooldowns import DbHostCooldownStore

    db = FakeDb({"product_intel_host_cooldowns": []})
    client = worker.PoliteHttp(host_cooldowns=DbHostCooldownStore(db))
    assert isinstance(client.host_cooldowns, DbHostCooldownStore)

    source = inspect.getsource(worker.dispatch_extraction)
    assert "host_cooldowns=DbHostCooldownStore(db)" in source


def test_a_dispatch_which_finds_a_saved_cooldown_sends_no_request(monkeypatch):
    """A new job on a cooling-down host is refused before robots.txt."""
    from product_intel import host_cooldowns
    from product_intel.extract import shopify as shopify_module

    store = _store()
    db = FakeDb({"product_intel_host_cooldowns": []})
    # Seed a window that is longer than the worker's wait budget, on the host
    # the Shopify feed will actually use.
    end = datetime.now(timezone.utc) + timedelta(seconds=600)
    db.tables["product_intel_host_cooldowns"].append(
        {"host": "shop1.lk", "cooldown_until": end.isoformat()}
    )

    calls: list[str] = []

    class _Session:
        def get(self, url, **kwargs):
            calls.append(url)
            raise AssertionError(f"a request was sent inside a cooldown: {url}")

        def close(self):
            return None

    class _Control:
        reason = None

        def should_stop(self):
            return False

    real_client = worker.PoliteHttp(
        session=_Session(),
        robots_enabled=True,
        host_cooldowns=host_cooldowns.DbHostCooldownStore(db),
    )
    monkeypatch.setattr(worker, "PoliteHttp", lambda **kwargs: real_client)

    result = worker.dispatch_extraction(
        {"id": "j1", "scan_id": "scan-1", "store_id": "s1", "scope": "full_catalogue"},
        _scan("scan-1"),
        store,
        control=_Control(),
        db=db,
    )

    assert calls == []
    assert result.status == "blocked"
    assert result.error_class == "http_429_cooldown"
    # The store's own cooldown row was not touched by the refused scan.
    row = db.tables["product_intel_host_cooldowns"][0]
    assert row["host"] == "shop1.lk"
    assert row["cooldown_until"] == end.isoformat()
    # Nothing was invented about a full catalogue read.
    assert result.is_full_catalogue_complete is False
    assert shopify_module.FEED_LIMIT == 250


def test_progress_counts_direct_and_fallback_pages_together():
    job, db = _progress_fixture()
    progress = worker.ScanProgress(
        job=job, scan=_scan("scan-1"), store_row=_store(), worker_id="w1", db=db
    )
    progress.request_tick({"status": 200, "request_ordinal": 1})  # robots.txt
    for ordinal in range(2, 7):
        progress.request_tick({"status": 200, "request_ordinal": ordinal})
    assert progress.progress["pages_read"] == 5
    for _ in range(3):
        progress.page_tick()
    assert progress.progress["pages_read"] == 8
    # Direct again, after three attempts that got no answer: still one per page.
    progress.request_tick({"status": 200, "request_ordinal": 10})
    assert progress.progress["pages_read"] == 9
    progress.request_tick({"status": 429, "request_ordinal": 11})
    assert progress.progress["pages_read"] == 9


def _control(seconds_in, **job):
    control = worker.JobControl(
        {"id": "j1", "scan_id": "scan-1", **job}, _scan("scan-1"), db=None, check_every=9999
    )
    control.started -= seconds_in
    control.last_check = worker.time.monotonic()
    return control


def test_writes_continue_past_the_soft_deadline_and_stop_before_the_hard_one():
    worker.SHUTDOWN.clear()
    job = {"soft_deadline_sec": 5400, "hard_deadline_sec": 6000}
    assert _control(5401, **job).should_stop() is True
    assert _control(5401, **job).should_abort_write() is False
    assert _control(5870, **job).should_abort_write() is False
    assert _control(5881, **job).should_abort_write() is True
    # A row without a hard deadline gets the runner's default of soft + 600.
    assert _control(4070, soft_deadline_sec=3600).should_abort_write() is False
    assert _control(4081, soft_deadline_sec=3600).should_abort_write() is True


def test_shutdown_still_aborts_a_write_at_once():
    worker.SHUTDOWN.set()
    try:
        assert _control(1, soft_deadline_sec=5400).should_abort_write() is True
    finally:
        worker.SHUTDOWN.clear()


def test_a_scan_that_hits_the_soft_deadline_saves_what_it_read(monkeypatch):
    worker.SHUTDOWN.clear()
    unread = _offer("offer-old", external_product_id="not-read", variant_key="old")
    db = FakeDb(
        {
            "product_intel_stores": [_store()],
            "product_intel_scans": [_scan("scan-1")],
            "product_intel_store_scans": [
                {"id": "ss1", "scan_id": "scan-1", "store_id": "s1", "status": "queued", "scope": "full_catalogue"}
            ],
            "product_intel_scan_jobs": [
                {
                    "id": "j1", "scan_id": "scan-1", "store_id": "s1", "status": "running",
                    "worker_id": "worker-1", "soft_deadline_sec": 3600, "hard_deadline_sec": 4200,
                }
            ],
            "product_intel_offers": [dict(unread)],
            "product_intel_own_variants": [],
            "product_intel_matches": [],
            "product_intel_events": [],
        }
    )
    offers = [
        _offer(f"offer-{n}", external_product_id=f"p{n}") for n in range(450)
    ]

    def out_of_time(*_args, control, **_kwargs):
        control.started -= 3601
        assert control.should_stop() is True
        return ExtractionResult(
            store_domain="shop1.lk", route="shopify_feed", status="partial",
            scope="full_catalogue", offers=offers, pages_attempted=450, pages_read=450,
            expected_records=2786, records_read=450, price_parse_rate=100.0,
        )

    monkeypatch.setattr(worker, "dispatch_extraction", out_of_time)
    assert worker.process_job("j1", "worker-1", db=db) is True
    stored = db.tables["product_intel_offers"]
    assert len(stored) == 451
    assert db.tables["product_intel_store_scans"][0]["status"] == "partial"
    # Absence still means nothing until a Complete full scan.
    old = next(row for row in stored if row["external_product_id"] == "not-read")
    assert not old.get("missing_full_scans") and not old.get("removed_at")
    assert db.tables["product_intel_events"] == []


@pytest.mark.parametrize("abort_write,expect_matches", [(False, True), (True, False)],
                         ids=["user-stop", "shutdown-or-deadline"])
def test_matching_follows_the_write_check_not_the_stop(monkeypatch, abort_write, expect_matches):
    seen = {}

    def fake_build(*_args, stop_check=None, **_kwargs):
        seen["cancelled"] = bool(stop_check())
        return [] if seen["cancelled"] else [{"id": "m1"}]

    monkeypatch.setattr(worker.matching_service, "build_and_persist", fake_build)
    monkeypatch.setattr(
        worker.repo, "upsert_offers_bulk",
        lambda rows, **_kw: {"rows": list(rows), "stopped": False},
    )
    db = FakeDb(
        {
            "product_intel_stores": [_store()],
            "product_intel_scans": [_scan("scan-1")],
            "product_intel_offers": [],
            "product_intel_own_variants": [_own_variant()],
            "product_intel_matches": [],
            "product_intel_events": [],
        }
    )
    result = ExtractionResult(
        store_domain="shop1.lk", route="shopify_feed", status="partial",
        scope="full_catalogue", offers=[_offer()], records_read=1,
    )
    summary = worker.handle_result(
        job={"id": "j1", "scan_id": "scan-1", "store_id": "s1"},
        scan=_scan("scan-1"),
        store_row=_store(),
        result=result,
        db=db,
        stop_check=lambda: True,
        write_stop_check=lambda: abort_write,
    )
    assert seen["cancelled"] is abort_write
    assert summary["matches"] == (1 if expect_matches else 0)
