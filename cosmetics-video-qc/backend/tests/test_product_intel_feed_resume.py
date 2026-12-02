"""Resumable Shopify feed scans: a catalogue assembled across several runs.

These tests exist because resuming changes what "this scan" means. A store that
is blocked at page 4 and finishes on the next run was read over TWO runs, and the
final Complete run only holds the pages it read itself. Every rule that decides
"this product disappeared" from a narrow per-run set of rows must instead see the
union of the runs that contributed.

Written before the assembly fix on purpose: the first two tests fail on the code
as it stands, which is the whole point of them.
"""

from __future__ import annotations

from datetime import datetime, timezone

from product_intel import worker
from product_intel.extract.shopify import FEED_LIMIT
from product_intel.models import ExtractionResult
from tests.product_intel_fake_db import FakeDb


def _store(*, is_own: bool = False) -> dict:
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
        "apify_fallback_enabled": False,
    }


def _scan(scan_id: str, *, status: str = "queued", **overrides) -> dict:
    row = {
        "id": scan_id,
        "mode": "full_catalogue",
        "scope": "full_catalogue",
        "status": status,
        "stop_requested_at": None,
    }
    row.update(overrides)
    return row


def _offer(
    product_id: str,
    *,
    price: float = 1000.0,
    stock: str = "in_stock",
    variant_key: str | None = None,
    **overrides,
) -> dict:
    """One extractor-shaped offer row (what shopify.read_feed produces)."""
    row = {
        "store_domain": "shop1.lk",
        "external_product_id": product_id,
        "external_variant_id": variant_key or f"v-{product_id}",
        "variant_key": variant_key or f"v-{product_id}",
        "handle": f"handle-{product_id}",
        "title": f"Product {product_id} 100ml",
        "brand_raw": "Brand",
        "product_type": "Cleanser",
        "barcode_raw": None,
        "gtin": None,
        "manufacturer_code": None,
        "variant_text": None,
        "size_text": "100ml",
        "size_value": 100,
        "size_unit": "ml",
        "country_edition": None,
        "source_url": f"https://shop1.lk/products/{product_id}",
        "extraction_route": "shopify_feed",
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


def _db(*, is_own: bool = False) -> FakeDb:
    tables = {
        "product_intel_stores": [_store(is_own=is_own)],
        "product_intel_scans": [],
        "product_intel_store_scans": [],
        "product_intel_scan_jobs": [],
        "product_intel_offers": [],
        "product_intel_own_products": [],
        "product_intel_own_variants": [],
        "product_intel_matches": [],
        "product_intel_events": [],
        "product_intel_spend_ledger": [],
    }
    return FakeDb(tables)


def _run(
    db: FakeDb,
    scan_id: str,
    offers: list[dict],
    *,
    status: str = "complete",
    is_own: bool = False,
    own_products: list[dict] | None = None,
    contributing: list[str] | None = None,
) -> dict:
    """One store scan. `offers` is exactly the set of pages this run read.

    `contributing` is what the checkpoint hands the worker: the runs that already
    fed this feed pass. Without it (a first attempt) the run stands alone.
    """
    db.tables["product_intel_scans"].append(_scan(scan_id, status="running"))
    db.tables["product_intel_store_scans"].append(
        {
            "id": f"ss-{scan_id}",
            "scan_id": scan_id,
            "store_id": "s1",
            "status": "queued",
            "scope": "full_catalogue",
            "created_at": f"2026-01-01T00:00:0{len(db.tables['product_intel_scans'])}",
        }
    )
    result = ExtractionResult(
        store_domain="cosmetics.lk" if is_own else "shop1.lk",
        route="shopify_feed_country_lk" if is_own else "shopify_feed",
        status=status,
        scope="full_catalogue",
        offers=[] if is_own else offers,
        own_products=own_products or [],
        pages_attempted=1,
        pages_read=1,
        records_read=len(offers),
        price_parse_rate=100.0,
    )
    scan_row = _scan(scan_id)
    if contributing is not None:
        # This is exactly what feed_checkpoints hands dispatch_extraction.
        scan_row["contributing_scan_ids"] = list(contributing)
    summary = worker.handle_result(
        job={"id": f"j-{scan_id}", "scan_id": scan_id, "store_id": "s1"},
        scan=scan_row,
        store_row=_store(is_own=is_own),
        result=result,
        db=db,
    )
    db.tables["product_intel_store_scans"][-1]["status"] = status
    return summary


# ---------------------------------------------------------------------------
# 1. Three runs assemble one catalogue and touch nothing that was read.
# ---------------------------------------------------------------------------


def test_three_runs_pages_1_2_then_3_4_then_5_leave_every_product_untouched():
    """The whole point of resuming: no row may be taxed for not being re-read.

    Run 1 reads pages 1-2 and is blocked; run 2 reads pages 3-4 and is blocked;
    run 3 reads page 5, pagination ends, so the catalogue is Complete. No product
    was removed from the store, so nothing may be marked missing or removed.
    """
    db = _db()

    page_1_2 = [_offer("p1"), _offer("p2")]
    page_3_4 = [_offer("p3"), _offer("p4")]
    page_5 = [_offer("p5")]

    _run(db, "scan-1", page_1_2, status="blocked")
    _run(db, "scan-2", page_3_4, status="blocked", contributing=["scan-1"])
    _run(db, "scan-3", page_5, status="complete", contributing=["scan-1", "scan-2"])

    stored = {row["external_product_id"]: row for row in db.tables["product_intel_offers"]}
    assert set(stored) == {"p1", "p2", "p3", "p4", "p5"}

    for product_id, row in stored.items():
        assert int(row.get("missing_full_scans") or 0) == 0, (
            f"{product_id} was charged a missing count for a run that did not read it"
        )
        assert row.get("removed_at") is None, f"{product_id} was marked removed"
        assert row.get("first_missing_scan_id") is None, product_id

    # And no removal event was invented.
    removed = [
        event
        for event in db.tables["product_intel_events"]
        if event.get("event_type") == "removed_product"
    ]
    assert removed == []


# ---------------------------------------------------------------------------
# 2. A change observed in an early run produces exactly one event.
# ---------------------------------------------------------------------------


def _price_events(db: FakeDb, event_type: str) -> list[dict]:
    return [
        event
        for event in db.tables["product_intel_events"]
        if event.get("event_type") == event_type
    ]


def test_a_price_drop_on_a_page_read_in_run_1_yields_exactly_one_event():
    """The change happened in run 1; run 1 must record it, and only once.

    A blocked run writes its rows but currently returns before building events,
    so the later Complete run compares against a snapshot that already holds the
    new price and finds nothing to report. The event is then lost forever.
    """
    db = _db()

    # The baseline: a complete first catalogue at 1000.
    _run(db, "scan-0", [_offer("p1"), _offer("p2"), _offer("p3")], status="complete")

    # Run 1 re-reads page 1 and sees p1 at 800. It is then blocked.
    _run(db, "scan-1", [_offer("p1", price=800.0)], status="blocked")
    # Run 2 reads page 2, blocked. Run 3 reads page 3 and completes.
    _run(db, "scan-2", [_offer("p2", price=1000.0)], status="blocked")
    _run(db, "scan-3", [_offer("p3", price=1000.0)], status="complete")

    drops = _price_events(db, "price_decrease")
    assert len(drops) == 1, f"expected exactly one price_decrease, got {len(drops)}"
    assert drops[0]["previous_value"]["price"] == 1000.0
    assert drops[0]["current_value"]["price"] == 800.0


def test_a_sold_out_on_a_page_read_in_run_1_yields_exactly_one_event():
    """Same rule for stock: run 1 observed it, so run 1 records it, once."""
    db = _db()

    _run(db, "scan-0", [_offer("p1"), _offer("p2"), _offer("p3")], status="complete")

    _run(db, "scan-1", [_offer("p1", stock="out_of_stock")], status="blocked")
    _run(db, "scan-2", [_offer("p2")], status="blocked")
    _run(db, "scan-3", [_offer("p3")], status="complete")

    sold_out = _price_events(db, "sold_out")
    assert len(sold_out) == 1, f"expected exactly one sold_out, got {len(sold_out)}"
    assert sold_out[0]["current_value"]["stock"] == "out_of_stock"
    # And it is not undone by a later run that never re-read p1.
    assert _price_events(db, "back_in_stock") == []


def test_a_back_in_stock_on_a_page_read_in_run_1_yields_exactly_one_event():
    """The other stock direction: observed in run 1, recorded once, never undone."""
    db = _db()

    _run(
        db,
        "scan-0",
        [_offer("p1", stock="out_of_stock"), _offer("p2"), _offer("p3")],
        status="complete",
    )

    _run(db, "scan-1", [_offer("p1", stock="in_stock")], status="blocked")
    _run(db, "scan-2", [_offer("p2")], status="blocked")
    _run(db, "scan-3", [_offer("p3")], status="complete")

    back = _price_events(db, "back_in_stock")
    assert len(back) == 1, f"expected exactly one back_in_stock, got {len(back)}"
    assert back[0]["previous_value"]["stock"] == "out_of_stock"
    assert back[0]["current_value"]["stock"] == "in_stock"
    # The later runs never re-read p1, so they cannot invent the opposite event.
    assert _price_events(db, "sold_out") == []


def test_a_new_product_on_a_page_read_in_run_1_yields_exactly_one_new_product():
    """A product first seen in a blocked run must still be reported, once.

    `new_product` is gated on `complete_full and baseline_exists` today, so a
    blocked run cannot emit it. The row is then stored, and the later Complete
    run sees it as already known — so the arrival is never reported at all.
    A blocked run with a baseline is exactly as good a witness as a Complete one.
    """
    db = _db()

    # The baseline: a complete catalogue that does NOT contain p9.
    _run(db, "scan-0", [_offer("p1"), _offer("p2"), _offer("p3")], status="complete")

    # Run 1 re-reads page 1 and finds a brand-new p9 alongside p1. Then blocked.
    _run(db, "scan-1", [_offer("p9"), _offer("p1")], status="blocked")
    _run(db, "scan-2", [_offer("p2")], status="blocked", contributing=["scan-1"])
    _run(db, "scan-3", [_offer("p3")], status="complete",
         contributing=["scan-1", "scan-2"])

    arrivals = _price_events(db, "new_product")
    assert len(arrivals) == 1, f"expected exactly one new_product, got {len(arrivals)}"
    # It is reported for the product that actually arrived, not for a known one.
    # `_value()` carries price/stock only, so identify the row through its id.
    by_id = {str(row["id"]): row for row in db.tables["product_intel_offers"]}
    arrived = by_id[str(arrivals[0]["offer_id"])]
    assert arrived["external_product_id"] == "p9"
    # And no second arrival was invented for p1/p2/p3.
    assert len({str(event.get("offer_id")) for event in arrivals}) == 1


def test_new_product_is_not_reported_without_a_baseline():
    """The first-ever scan of a store reports no arrivals, as before."""
    db = _db()
    _run(db, "scan-1", [_offer("p1")], status="blocked")
    _run(db, "scan-2", [_offer("p2")], status="complete")
    assert _price_events(db, "new_product") == []


# ---------------------------------------------------------------------------
# 3. The own-store tables have no absence rule at all; prove it stays that way.
# ---------------------------------------------------------------------------


def test_three_own_store_runs_leave_every_own_product_and_variant():
    db = _db(is_own=True)

    def own(product_id: str) -> dict:
        return {
            "external_product_id": product_id,
            "handle": f"h-{product_id}",
            "title": f"Own {product_id} 100ml",
            "vendor": "Brand",
            "product_type": "Cleanser",
            "source_url": f"https://cosmetics.lk/products/h-{product_id}",
            "image_source_url": None,
            "variants": [
                {
                    "external_variant_id": f"v-{product_id}",
                    "title": "Default Title",
                    "sku": f"SKU-{product_id}",
                    "barcode_raw": None,
                    "gtin": None,
                    "size_text": "100ml",
                    "size_value": 100,
                    "size_unit": "ml",
                    "stock_state": "in_stock",
                    "stock_source": "country_lk_feed",
                    "currency": "LKR",
                    "price_lkr": 1000.0,
                    "effective_price_lkr": 1000.0,
                    "source_url": f"https://cosmetics.lk/products/h-{product_id}",
                    "extraction_route": "shopify_feed_country_lk",
                }
            ],
        }

    _run(db, "scan-1", [], status="blocked", is_own=True,
         own_products=[own("p1"), own("p2")])
    _run(db, "scan-2", [], status="blocked", is_own=True,
         own_products=[own("p3"), own("p4")])
    _run(db, "scan-3", [], status="complete", is_own=True,
         own_products=[own("p5")])

    products = {row["external_product_id"] for row in db.tables["product_intel_own_products"]}
    variants = {row["external_variant_id"] for row in db.tables["product_intel_own_variants"]}
    assert products == {"p1", "p2", "p3", "p4", "p5"}
    assert variants == {"v-p1", "v-p2", "v-p3", "v-p4", "v-p5"}
    # No own row carries a removal/absence marker: the tables have no such column
    # and no code path may invent one.
    for row in db.tables["product_intel_own_products"]:
        assert "removed_at" not in row
        assert "missing_full_scans" not in row


# ---------------------------------------------------------------------------
# 4. The finishing run records the assembled catalogue, not just its own pages.
# ---------------------------------------------------------------------------


class _FakeClient:
    """The only surface dispatch_extraction touches on a patched read_feed."""

    requests_made = 0
    rate_limit_events: list = []

    def close(self):
        return None


class _Control:
    reason = None

    def should_stop(self):
        return False


def _previous_offer(product_id: str, scan_id: str) -> dict:
    return {
        "id": f"row-{product_id}",
        "store_id": "s1",
        "scan_id": scan_id,
        "external_product_id": product_id,
        "variant_key": f"v-{product_id}",
        "source_url": f"https://shop1.lk/products/{product_id}",
    }


def _resume_db(*, previous_offers: list[dict], baseline_records: int) -> FakeDb:
    return FakeDb(
        {
            "product_intel_stores": [_store()],
            "product_intel_store_scans": [
                {
                    "id": "ss-0",
                    "scan_id": "scan-0",
                    "store_id": "s1",
                    "status": "complete",
                    "scope": "full_catalogue",
                    "records_read": baseline_records,
                    "finished_at": "2026-01-01T00:00:00+00:00",
                }
            ],
            "product_intel_feed_checkpoints": [
                {
                    "id": "c1",
                    "store_id": "s1",
                    "feed_pass": "plain",
                    "next_page": 5,
                    "pages_read_total": 4,
                    "products_read_total": 4,
                    "contributing_scan_ids": ["scan-1", "scan-2"],
                    "page_size": FEED_LIMIT,
                    "feed_host": "shop1.lk",
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                    "last_429_at": "2026-11-30T10:00:00+00:00",
                    "pages_read_before_last_429": 3,
                }
            ],
            "product_intel_offers": previous_offers,
            "product_intel_own_products": [],
            "product_intel_own_variants": [],
        }
    )


def _dispatch(
    monkeypatch,
    db: FakeDb,
    *,
    scan_id: str,
    result: ExtractionResult,
    checkpoint_calls: list[dict] | None = None,
    seen_start: list[int] | None = None,
) -> ExtractionResult:
    monkeypatch.setattr(worker, "PoliteHttp", lambda **_kwargs: _FakeClient())

    def fake_read_feed(_client, _store, **kwargs):
        if seen_start is not None:
            seen_start.append(int(kwargs.get("start_page") or 1))
        callback = kwargs.get("checkpoint")
        for info in checkpoint_calls or []:
            callback(info)
        return result

    monkeypatch.setattr(worker.shopify, "read_feed", fake_read_feed)
    return worker.dispatch_extraction(
        {
            "id": f"j-{scan_id}",
            "scan_id": scan_id,
            "store_id": "s1",
            "scope": "full_catalogue",
        },
        {"id": scan_id, "mode": "full_catalogue", "scope": "full_catalogue"},
        _store(),
        control=_Control(),
        db=db,
    )


def _feed_result(offers: list[dict], *, status: str = "complete") -> ExtractionResult:
    return ExtractionResult(
        store_domain="shop1.lk",
        route="shopify_feed",
        status=status,
        scope="full_catalogue",
        offers=offers,
        pages_read=1,
        records_read=len(offers),
    )


def test_a_resumed_complete_run_records_the_assembled_count_and_stays_complete(monkeypatch):
    """Run 3 read only page 5; its Complete row must describe all five products.

    Comparing its own two offers with the previous Complete catalogue would
    report a 60% drop and wrongly downgrade every resumed scan to Partial.
    """
    db = _resume_db(
        previous_offers=[
            _previous_offer("p1", "scan-1"),
            _previous_offer("p2", "scan-1"),
            _previous_offer("p3", "scan-1"),
            _previous_offer("p4", "scan-2"),
        ],
        baseline_records=5,
    )
    seen: list[int] = []

    result = _dispatch(
        monkeypatch,
        db,
        scan_id="scan-3",
        result=_feed_result([_offer("p3"), _offer("p5")]),
        seen_start=seen,
    )

    assert seen == [5], "the resume must start on the checkpoint page"
    assert result.status == "complete"
    assert result.records_read == 5, "the scan row must hold the assembled total"
    assert db.tables["product_intel_feed_checkpoints"] == []


def test_a_resumed_drift_beyond_three_percent_is_partial_and_still_clears_the_cursor(monkeypatch):
    """The assembled count is what drift measures; the cursor stays cleared."""
    db = _resume_db(
        previous_offers=[
            _previous_offer("p1", "scan-1"),
            _previous_offer("p2", "scan-1"),
            _previous_offer("p3", "scan-1"),
        ],
        baseline_records=3,
    )

    result = _dispatch(
        monkeypatch,
        db,
        scan_id="scan-3",
        result=_feed_result([_offer("p3"), _offer("p5")]),
    )

    # p1, p2, p3 and p5: four records, 33% above the three-record baseline.
    assert result.records_read == 4
    assert result.status == "partial"
    assert any(
        "assembled across runs; count differs from the last complete scan" in note
        for note in result.notes
    )
    assert db.tables["product_intel_feed_checkpoints"] == []


def test_a_resumed_checkpoint_accumulates_pages_and_keeps_the_last_429_telemetry(monkeypatch):
    """Four pages were saved before the block; two more make six, not two."""
    db = _resume_db(previous_offers=[], baseline_records=0)

    result = _dispatch(
        monkeypatch,
        db,
        scan_id="scan-3",
        result=_feed_result([], status="blocked"),
        checkpoint_calls=[
            {
                "next_page": 6,
                "pages_read": 2,
                "products_read": 8,
                "refused": False,
            }
        ],
    )

    assert result.status == "blocked"
    row = db.tables["product_intel_feed_checkpoints"][0]
    assert row["next_page"] == 6
    assert row["pages_read_total"] == 6
    # A successful page must not erase what the previous 429 taught us.
    assert row["last_429_at"] == "2026-11-30T10:00:00+00:00"
    assert row["pages_read_before_last_429"] == 3


def test_the_assembled_own_count_uses_variants_from_every_attempt():
    db = FakeDb(
        {
            "product_intel_own_variants": [
                {"id": "x1", "external_variant_id": "v-p1", "scan_id": "scan-1"},
                {"id": "x2", "external_variant_id": "v-p2", "scan_id": "scan-1"},
            ]
        }
    )

    count = worker._assembled_record_count(  # noqa: SLF001
        store_row={"id": "s1", "is_own": True},
        previous_scan_ids=["scan-1"],
        current_rows=[
            {"external_variant_id": "v-p2"},
            {"external_variant_id": "v-p3"},
        ],
        db=db,
    )

    assert count == 3
