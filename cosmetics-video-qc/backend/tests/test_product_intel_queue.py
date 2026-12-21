from __future__ import annotations

from product_intel import queue
from tests.product_intel_fake_db import FakeDb


def _stores():
    return [
        {
            "id": "s1",
            "domain": "shop1.lk",
            "display_name": "Shop 1",
            "is_enabled": True,
            "platform": "shopify",
            "extraction_route": "shopify_feed",
            "base_url": "https://shop1.lk",
            "brand_scope_available": False,
        },
        {
            "id": "s2",
            "domain": "watsans.lk",
            "display_name": "Watsons",
            "is_enabled": True,
            "platform": "custom",
            "extraction_route": "custom_jsonld",
            "base_url": "https://watsans.lk",
            "brand_scope_available": True,
        },
    ]


def _db():
    return FakeDb(
        {
            "product_intel_stores": _stores(),
            "product_intel_scans": [],
            "product_intel_store_scans": [],
            "product_intel_scan_jobs": [],
        }
    )


def test_enqueue_creates_one_store_result_and_job_per_selected_store():
    db = _db()
    result = queue.enqueue_scan(["s1", "s2"], mode="full_catalogue", scope="full_catalogue", db=db)
    assert result["jobs_created"] == 2
    assert len(db.tables["product_intel_store_scans"]) == 2
    assert len(db.tables["product_intel_scan_jobs"]) == 2
    assert result["scan"]["status"] == "queued"
    watsans_job = next(
        row for row in db.tables["product_intel_scan_jobs"] if row["store_id"] == "s2"
    )
    assert watsans_job["soft_deadline_sec"] == 9000
    assert watsans_job["hard_deadline_sec"] == 9600


def test_brand_scope_is_only_applied_where_the_store_supports_it():
    db = _db()
    queue.enqueue_scan(["s1", "s2"], scope="brand_scoped", db=db)
    rows = {row["store_id"]: row for row in db.tables["product_intel_store_scans"]}
    assert rows["s1"]["scope"] == "full_catalogue"
    assert rows["s2"]["scope"] == "brand_scoped"


def test_an_active_store_is_not_checked_and_the_other_store_still_runs():
    db = _db()
    db.tables["product_intel_scan_jobs"].append(
        {
            "id": "existing",
            "scan_id": "old-scan",
            "store_id": "s1",
            "status": "running",
        }
    )
    result = queue.enqueue_scan(["s1", "s2"], db=db)
    assert result["jobs_created"] == 1
    rows = {row["store_id"]: row for row in db.tables["product_intel_store_scans"]}
    assert rows["s1"]["status"] == "not_checked"
    assert "already running" in rows["s1"]["note"].lower()
    assert rows["s2"]["status"] == "queued"


def test_all_stores_active_finalises_a_partial_scan():
    db = _db()
    db.tables["product_intel_scan_jobs"].append(
        {"id": "existing", "scan_id": "old", "store_id": "s1", "status": "running"}
    )
    db.tables["product_intel_scan_jobs"].append(
        {"id": "existing2", "scan_id": "old", "store_id": "s2", "status": "queued"}
    )
    result = queue.enqueue_scan(["s1", "s2"], db=db)
    assert result["jobs_created"] == 0
    assert result["scan"]["status"] == "partial"


def test_stop_marks_queued_jobs_stopped_and_store_results_partial():
    db = FakeDb(
        {
            "product_intel_scans": [
                {"id": "scan-1", "status": "running", "stop_requested_at": None, "stop_requested_by": None}
            ],
            "product_intel_scan_jobs": [
                {"id": "j1", "scan_id": "scan-1", "store_id": "s1", "status": "queued"},
                {"id": "j2", "scan_id": "scan-1", "store_id": "s2", "status": "running"},
            ],
            "product_intel_store_scans": [
                {"id": "ss1", "scan_id": "scan-1", "store_id": "s1", "status": "queued"},
                {"id": "ss2", "scan_id": "scan-1", "store_id": "s2", "status": "running"},
            ],
        }
    )
    result = queue.stop_scan("scan-1", "user-1", db=db)
    assert result["stop_requested_by"] == "user-1"
    jobs = {row["id"]: row for row in db.tables["product_intel_scan_jobs"]}
    assert jobs["j1"]["status"] == "stopped"
    assert jobs["j2"]["status"] == "running"
    stores = {row["store_id"]: row for row in db.tables["product_intel_store_scans"]}
    assert stores["s1"]["status"] == "partial"
    assert stores["s2"]["status"] == "running"


def test_tracked_urls_require_a_verified_match():
    """Tracked mode follows the one mode: barcode-verified or confirmed only."""
    db = FakeDb(
        {
            "product_intel_offers": [
                {"id": "o1", "store_id": "s1", "source_url": "https://shop/p1"},
                {"id": "o2", "store_id": "s1", "source_url": "https://shop/p2"},
                {"id": "o3", "store_id": "s1", "source_url": "https://shop/p3"},
                {"id": "o4", "store_id": "s1", "source_url": "https://shop/p4"},
            ],
            "product_intel_matches": [
                {"id": "m1", "store_id": "s1", "offer_id": "o1", "state": "accepted", "confidence": "barcode_verified", "reason": "barcode"},
                {"id": "m2", "store_id": "s1", "offer_id": "o2", "state": "pending", "confidence": "name_strong", "reason": "strong_name"},
                {"id": "m3", "store_id": "s1", "offer_id": "o3", "state": "rejected", "confidence": "confirmed", "reason": "strong_name"},
                {"id": "m4", "store_id": "s1", "offer_id": "o4", "state": "accepted", "confidence": "confirmed", "reason": "barcode"},
            ],
        }
    )
    assert queue.tracked_urls_for_store("s1", db=db) == [
        "https://shop/p1",
        "https://shop/p4",
    ]


def test_deadlines_tracked_and_defaults():
    store = {"domain": "beautyharbour.lk"}
    assert queue.store_deadlines(store, "full_catalogue", "full_catalogue") == (3600, 4200)
    assert queue.store_deadlines(store, "tracked", "tracked") == (2400, 3000)
    assert queue.store_deadlines({"domain": "watsans.lk"}, "full_catalogue", "brand_scoped") == (
        4200,
        4800,
    )


def test_scan_deadlines_match_the_frontend_copy():
    """The frontend inserts the job rows, so its numbers are the ones production uses."""
    import re
    from pathlib import Path

    from product_intel import queue

    source = (
        Path(__file__).resolve().parents[2] / "frontend/src/lib/productIntel/scanPlan.js"
    ).read_text(encoding="utf-8")
    body = source[source.index("export function storeDeadlines"):]
    body = body[: body.index("\n}")]

    def number(pattern):
        return int(re.search(pattern, body).group(1))

    assert number(r"let soft = (\d+);") == queue.DEFAULT_SOFT_DEADLINE
    assert number(r'"brand_scoped"\) soft = (\d+);') == queue.WATSANS_BRAND_SOFT
    assert number(r'"full_catalogue"\) soft = (\d+);') == queue.WATSANS_FULL_SOFT
    assert number(r"hard: soft \+ (\d+)") == queue.HARD_MARGIN


# --- A partial full scan is continued, not restarted -------------------------

from datetime import datetime, timedelta, timezone  # noqa: E402


def _store_scan(db, status, hours_ago, *, scope="full_catalogue", store_id="s2"):
    finished = datetime.now(timezone.utc) - timedelta(hours=hours_ago)
    db.tables["product_intel_store_scans"].append(
        {
            "id": f"ss{len(db.tables['product_intel_store_scans'])}",
            "scan_id": f"sc{len(db.tables['product_intel_store_scans'])}",
            "store_id": store_id,
            "status": status,
            "scope": scope,
            "finished_at": finished.isoformat(),
        }
    )


def _job(db, store_id):
    return next(
        row
        for row in reversed(db.tables["product_intel_scan_jobs"])
        if row["store_id"] == store_id
    )


def test_a_fresh_partial_full_scan_is_resumed_not_restarted():
    db = _db()
    _store_scan(db, "partial", 2)
    queue.enqueue_scan(["s2"], mode="full_catalogue", scope="full_catalogue", db=db)
    assert _job(db, "s2")["details"].get("repair") is True


def test_a_store_with_no_scan_history_starts_a_normal_full_scan():
    db = _db()
    queue.enqueue_scan(["s2"], mode="full_catalogue", scope="full_catalogue", db=db)
    assert not _job(db, "s2")["details"].get("repair")


def test_a_complete_last_scan_starts_a_normal_full_scan():
    db = _db()
    _store_scan(db, "partial", 30)
    _store_scan(db, "complete", 2)
    queue.enqueue_scan(["s2"], mode="full_catalogue", scope="full_catalogue", db=db)
    assert not _job(db, "s2")["details"].get("repair")


def test_a_partial_scan_older_than_a_day_is_not_resumed():
    db = _db()
    _store_scan(db, "partial", queue.RESUME_WINDOW_HOURS + 1)
    queue.enqueue_scan(["s2"], mode="full_catalogue", scope="full_catalogue", db=db)
    assert not _job(db, "s2")["details"].get("repair")


def test_resuming_stops_after_a_few_tries_in_a_row():
    db = _db()
    for hours in range(queue.RESUME_MAX_IN_A_ROW + 1, 0, -1):
        _store_scan(db, "partial", hours)
    queue.enqueue_scan(["s2"], mode="full_catalogue", scope="full_catalogue", db=db)
    assert not _job(db, "s2")["details"].get("repair")


def test_stores_that_cannot_resume_page_by_page_never_get_the_repair_flag():
    db = _db()
    _store_scan(db, "partial", 2, store_id="s1")
    queue.enqueue_scan(["s1"], mode="full_catalogue", scope="full_catalogue", db=db)
    assert not _job(db, "s1")["details"].get("repair")


def test_tracked_and_brand_scans_are_never_resumed():
    db = _db()
    _store_scan(db, "partial", 2)
    queue.enqueue_scan(["s2"], mode="tracked", scope="tracked", db=db)
    assert not _job(db, "s2")["details"].get("repair")
    db = _db()
    _store_scan(db, "partial", 2)
    queue.enqueue_scan(["s2"], mode="full_catalogue", scope="brand_scoped", db=db)
    assert not _job(db, "s2")["details"].get("repair")
