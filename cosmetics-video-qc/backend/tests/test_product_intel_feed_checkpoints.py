"""The resume cursor: freshness, request shape, and who may clear it.

Every test uses a fake clock and a fake transport. Nothing here opens a socket,
and no test spends a Shopify allowance.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

from product_intel import feed_checkpoints, worker
from product_intel.extract.shopify import FEED_LIMIT, read_feed
from product_intel.feed_checkpoints import (
    PASS_COUNTRY_LK,
    PASS_PLAIN,
    feed_pass_for,
    max_age_hours,
)
from product_intel.models import StoreConfig
from product_intel.polite_http import PoliteHttp
from tests.product_intel_fake_db import FakeDb
from tests.product_intel_fake_http import FakeResponse, FakeSession

HOST = "shop.test"


class FakeClock:
    def __init__(self, start: float = 1_800_000_000.0) -> None:
        self.now = float(start)
        self.sleeps: list[float] = []

    def monotonic(self) -> float:
        return self.now

    def wall(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(float(seconds))
        self.now += float(seconds)


def _store(*, domain: str = HOST, is_own: bool = False, route: str = "shopify_feed") -> StoreConfig:
    return StoreConfig(
        id="s1",
        domain=domain,
        display_name=domain,
        is_own=is_own,
        platform="shopify",
        extraction_route=route,
        base_url=f"https://{domain}",
        feed_origin=f"https://{domain}",
        brand_source="vendor",
        stock_source="country_lk_feed" if is_own else "feed",
    )


def _page(count: int, *, offset: int = 0) -> bytes:
    return json.dumps(
        {
            "products": [
                {
                    "id": offset + index,
                    "handle": f"p{offset + index}",
                    "title": f"Product {offset + index} 100ml",
                    "vendor": "Brand",
                    "variants": [
                        {
                            "id": (offset + index) * 10,
                            "title": "Default Title",
                            "price": "1000.00",
                            "compare_at_price": None,
                            "available": True,
                            "sku": None,
                            "barcode": None,
                        }
                    ],
                }
                for index in range(count)
            ]
        }
    ).encode("utf-8")


def _client(router, clock: FakeClock, *, stop_check=None) -> PoliteHttp:
    return PoliteHttp(
        session=FakeSession(router),
        min_interval_sec=1.0,
        robots_enabled=False,
        sleep=clock.sleep,
        clock=clock.monotonic,
        wall_clock=clock.wall,
        jitter=lambda: 0.0,
        # The worker wires the same predicate into both places: the client so a
        # wait is interruptible, and read_feed so a stop between pages is seen.
        stop_check=stop_check,
    )


def _db() -> FakeDb:
    return FakeDb({"product_intel_feed_checkpoints": []})


# --------------------------------------------------------------- constants ---


def test_the_two_feed_passes_are_separate_keys():
    assert feed_pass_for(is_own=True, route="shopify_feed_country_lk") == PASS_COUNTRY_LK
    assert feed_pass_for(is_own=False, route="shopify_feed") == PASS_PLAIN
    # The route decides too, so a store reconfigured to the LK pass moves cursors.
    assert feed_pass_for(is_own=False, route="shopify_feed_country_lk") == PASS_COUNTRY_LK
    assert PASS_PLAIN != PASS_COUNTRY_LK


def test_the_max_age_defaults_to_24_hours(monkeypatch):
    monkeypatch.delenv("PRODUCT_INTEL_FEED_CHECKPOINT_MAX_AGE_HOURS", raising=False)
    assert max_age_hours() == 24.0
    monkeypatch.setenv("PRODUCT_INTEL_FEED_CHECKPOINT_MAX_AGE_HOURS", "6")
    assert max_age_hours() == 6.0
    for bad in ("", "not-a-number", "0", "-3"):
        monkeypatch.setenv("PRODUCT_INTEL_FEED_CHECKPOINT_MAX_AGE_HOURS", bad)
        assert max_age_hours() == 24.0, bad


# ------------------------------------------------------ freshness and shape ---


def _row(**overrides) -> dict:
    row = {
        "id": "c1",
        "store_id": "s1",
        "feed_pass": PASS_PLAIN,
        "next_page": 4,
        "pages_read_total": 3,
        "products_read_total": 750,
        "contributing_scan_ids": ["scan-1"],
        "page_size": FEED_LIMIT,
        "feed_host": HOST,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    row.update(overrides)
    return row


def test_a_fresh_checkpoint_is_loaded():
    db = _db()
    db.tables["product_intel_feed_checkpoints"].append(_row())
    stored = feed_checkpoints.load(
        "s1", feed_pass=PASS_PLAIN, page_size=FEED_LIMIT, feed_host=HOST, db=db
    )
    assert stored is not None
    assert stored.next_page == 4
    assert stored.contributing_scan_ids == ["scan-1"]


def test_a_checkpoint_older_than_max_age_is_ignored():
    db = _db()
    stale = (datetime.now(timezone.utc) - timedelta(hours=25)).isoformat()
    db.tables["product_intel_feed_checkpoints"].append(_row(updated_at=stale))
    assert feed_checkpoints.load(
        "s1", feed_pass=PASS_PLAIN, page_size=FEED_LIMIT, feed_host=HOST, db=db
    ) is None


def test_a_checkpoint_inside_max_age_is_used():
    db = _db()
    fresh = (datetime.now(timezone.utc) - timedelta(hours=23)).isoformat()
    db.tables["product_intel_feed_checkpoints"].append(_row(updated_at=fresh))
    assert feed_checkpoints.load(
        "s1", feed_pass=PASS_PLAIN, page_size=FEED_LIMIT, feed_host=HOST, db=db
    ) is not None


def test_a_changed_page_size_discards_the_checkpoint():
    db = _db()
    db.tables["product_intel_feed_checkpoints"].append(_row(page_size=100))
    assert feed_checkpoints.load(
        "s1", feed_pass=PASS_PLAIN, page_size=FEED_LIMIT, feed_host=HOST, db=db
    ) is None


def test_a_changed_feed_host_discards_the_checkpoint():
    db = _db()
    db.tables["product_intel_feed_checkpoints"].append(_row(feed_host="old.myshopify.com"))
    assert feed_checkpoints.load(
        "s1", feed_pass=PASS_PLAIN, page_size=FEED_LIMIT, feed_host=HOST, db=db
    ) is None


def test_the_two_passes_never_share_a_cursor():
    db = _db()
    db.tables["product_intel_feed_checkpoints"].append(_row(feed_pass=PASS_COUNTRY_LK))
    assert feed_checkpoints.load(
        "s1", feed_pass=PASS_PLAIN, page_size=FEED_LIMIT, feed_host=HOST, db=db
    ) is None
    assert feed_checkpoints.load(
        "s1", feed_pass=PASS_COUNTRY_LK, page_size=FEED_LIMIT, feed_host=HOST, db=db
    ) is not None


def test_a_broken_database_reads_as_no_checkpoint():
    class Broken:
        def table(self, name):
            raise ConnectionError("database is down")

    assert feed_checkpoints.load(
        "s1", feed_pass=PASS_PLAIN, page_size=FEED_LIMIT, feed_host=HOST, db=Broken()
    ) is None
    # And a failed save must not raise into the scan.
    assert feed_checkpoints.save(
        "s1",
        feed_pass=PASS_PLAIN,
        next_page=4,
        pages_read_total=3,
        products_read_total=750,
        contributing_scan_ids=["scan-1"],
        page_size=FEED_LIMIT,
        feed_host=HOST,
        db=Broken(),
    ) is False


# --------------------------------------------- 429 on page 4 of 6 resumes there ---


def test_a_429_on_page_4_of_6_checkpoints_page_4_and_resumes_there():
    """The core acceptance case, end to end through read_feed."""
    clock = FakeClock()
    seen: list[str] = []

    def router(url):
        seen.append(url)
        if "page=4" in url:
            return FakeResponse(status_code=429, headers={"Retry-After": "600"})
        page = 1
        if "page=" in url:
            page = int(url.split("page=")[1].split("&")[0])
        return FakeResponse(status_code=200, body=_page(250 if page < 6 else 1, offset=page * 1000))

    saved: list[dict] = []
    client = _client(router, clock)
    result = read_feed(
        client,
        _store(),
        start_page=1,
        checkpoint=saved.append,
    )

    assert result.status == "blocked"
    # The refused page, NOT the page after it.
    assert saved[-1]["next_page"] == 4
    assert saved[-1]["refused"] is True
    assert saved[-1]["pages_read"] == 3
    # Pages 1-3 were read; page 4 was refused.
    assert result.pages_read == 3


def test_a_resumed_scan_starts_at_the_saved_page_and_finishes():
    clock = FakeClock()
    seen: list[str] = []

    def router(url):
        seen.append(url)
        page = int(url.split("page=")[1].split("&")[0]) if "page=" in url else 1
        return FakeResponse(status_code=200, body=_page(250 if page < 6 else 1, offset=page * 1000))

    client = _client(router, clock)
    saved: list[dict] = []
    result = read_feed(client, _store(), start_page=4, checkpoint=saved.append)

    assert result.status == "complete"
    assert "page=1" not in " ".join(seen), "a resume must never re-read page 1"
    assert "page=4" in seen[0], seen[0]
    assert result.pages_read == 3  # pages 4, 5, 6
    # Even the page that ended pagination was saved, so a crash before the
    # Complete run clears the cursor cannot re-read page 6 on the next attempt.
    assert saved[-1]["next_page"] == 7


def test_a_stop_during_the_spacing_wait_leaves_the_checkpoint_alone():
    """A stop makes no request and must not move or clear the cursor."""
    clock = FakeClock()
    saved: list[dict] = []
    stop = lambda: len(clock.sleeps) >= 1  # noqa: E731

    client = _client(
        lambda url: FakeResponse(status_code=200, body=_page(250, offset=1000)),
        clock,
        stop_check=stop,
    )
    result = read_feed(
        client,
        _store(),
        start_page=1,
        stop_requested=stop,
        checkpoint=saved.append,
    )
    assert result.status == "partial"
    # Exactly one checkpoint, from the page that WAS read; the stop added none.
    assert [entry["next_page"] for entry in saved] == [2]
    assert saved[-1]["refused"] is False


def test_the_page_size_and_host_are_recorded_so_a_resume_cannot_land_elsewhere():
    clock = FakeClock()

    def router(url):
        return FakeResponse(status_code=200, body=_page(250))

    client = _client(router, clock)
    saved: list[dict] = []
    read_feed(client, _store(), start_page=1, checkpoint=saved.append, page_limit=1)
    # read_feed itself does not know the host; the worker supplies both fields,
    # so assert the shape the worker reads back.
    assert {"next_page", "pages_read", "products_read", "refused"} <= set(saved[0])

    db = _db()
    feed_checkpoints.save(
        "s1",
        feed_pass=PASS_PLAIN,
        next_page=4,
        pages_read_total=3,
        products_read_total=750,
        contributing_scan_ids=["scan-1"],
        page_size=FEED_LIMIT,
        feed_host=HOST,
        db=db,
    )
    row = db.tables["product_intel_feed_checkpoints"][0]
    assert row["page_size"] == FEED_LIMIT
    assert row["feed_host"] == HOST


# ------------------------------------------------------------ drift (item 6) ---


def _drift_result(records_read: int):
    from product_intel.models import ExtractionResult

    return ExtractionResult(
        store_domain=HOST,
        route="shopify_feed",
        status="complete",
        scope="full_catalogue",
        records_read=records_read,
        pages_read=6,
    )


def _db_with_last_complete(records_read: int) -> FakeDb:
    db = FakeDb(
        {
            "product_intel_store_scans": [
                {
                    "id": "ss0",
                    "scan_id": "scan-0",
                    "store_id": "s1",
                    "status": "complete",
                    "scope": "full_catalogue",
                    "records_read": records_read,
                    "finished_at": "2026-01-01T00:00:00+00:00",
                }
            ]
        }
    )
    return db


def test_a_count_within_three_percent_stays_complete():
    db = _db_with_last_complete(1000)
    result = _drift_result(1029)
    worker._flag_assembly_drift(result, store_row={"id": "s1"}, db=db)  # noqa: SLF001
    assert result.status == "complete"
    assert result.notes == []


def test_a_count_beyond_three_percent_becomes_partial_with_the_note():
    db = _db_with_last_complete(1000)
    result = _drift_result(1100)
    worker._flag_assembly_drift(result, store_row={"id": "s1"}, db=db)  # noqa: SLF001
    assert result.status == "partial"
    assert any(
        "assembled across runs; count differs from the last complete scan" in note
        for note in result.notes
    )


def test_no_previous_complete_scan_skips_the_drift_rule():
    db = FakeDb({"product_intel_store_scans": []})
    result = _drift_result(500)
    worker._flag_assembly_drift(result, store_row={"id": "s1"}, db=db)  # noqa: SLF001
    assert result.status == "complete"


def test_a_failed_drift_read_never_fails_the_scan():
    class Broken:
        def table(self, name):
            raise ConnectionError("database is down")

    result = _drift_result(500)
    worker._flag_assembly_drift(result, store_row={"id": "s1"}, db=Broken())  # noqa: SLF001
    assert result.status == "complete"


# ------------------------------------------------- duplicated products dedupe ---


def test_a_product_read_in_two_runs_is_stored_once():
    """Drift on the store's side can repeat a product; the natural key dedupes."""
    from product_intel.models import ExtractionResult

    db = FakeDb(
        {
            "product_intel_stores": [
                {
                    "id": "s1",
                    "domain": HOST,
                    "display_name": HOST,
                    "is_own": False,
                    "platform": "shopify",
                    "extraction_route": "shopify_feed",
                    "base_url": f"https://{HOST}",
                    "feed_origin": f"https://{HOST}",
                    "brand_source": "vendor",
                    "stock_source": "feed",
                }
            ],
            "product_intel_offers": [],
            "product_intel_own_variants": [],
            "product_intel_matches": [],
            "product_intel_events": [],
            "product_intel_store_scans": [],
            "product_intel_scans": [],
        }
    )

    def offer_row() -> dict:
        return {
            "external_product_id": "p1",
            "external_variant_id": "v1",
            "variant_key": "v1",
            "handle": "p1",
            "title": "Product p1 100ml",
            "brand_raw": "Brand",
            "stock_state": "in_stock",
            "currency": "LKR",
            "price_lkr": 1000.0,
            "effective_price_lkr": 1000.0,
            "source_url": f"https://{HOST}/products/p1",
        }

    for scan_id in ("scan-1", "scan-2"):
        result = ExtractionResult(
            store_domain=HOST,
            route="shopify_feed",
            status="blocked",
            scope="full_catalogue",
            offers=[offer_row()],
            records_read=1,
        )
        worker.handle_result(
            job={"id": f"j-{scan_id}", "scan_id": scan_id, "store_id": "s1"},
            scan={"id": scan_id, "mode": "full_catalogue", "scope": "full_catalogue"},
            store_row=db.tables["product_intel_stores"][0],
            result=result,
            db=db,
        )

    assert len(db.tables["product_intel_offers"]) == 1
    assert db.tables["product_intel_offers"][0]["external_product_id"] == "p1"
