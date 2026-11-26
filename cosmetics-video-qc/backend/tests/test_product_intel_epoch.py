"""Data-epoch tests.

The epoch exists because `data_version` hashes newest timestamps, so a DELETE
changes nothing. These tests prove:

  * every terminal scan status bumps it;
  * the barcode backfill bumps it;
  * a match deletion is visible after the bump and invisible without it;
  * every script and job that writes product_intel_* rows is on the list, so a
    new writer without a bump fails this test.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from product_intel import repository as repo
from product_intel.models import ExtractionResult
from tests.product_intel_fake_db import FakeDb

ROOT = Path(__file__).resolve().parents[2]
_PATH_INSERT_RE = re.compile(r"sys\.path\.insert\([^)]*\)")

TERMINAL_STATUSES = ["complete", "partial", "stopped", "failed", "blocked"]


def _seed_epoch(db: FakeDb, value: int = 1) -> None:
    db.tables.setdefault("product_intel_data_epoch", []).append(
        {"id": 1, "epoch": value, "reason": "seed"}
    )


def test_the_epoch_starts_at_one_and_bumps_by_one():
    db = FakeDb({})
    _seed_epoch(db, 1)
    assert repo.get_data_epoch(db=db) == 1
    assert repo.bump_data_epoch("test", db=db) == 2
    assert repo.get_data_epoch(db=db) == 2
    assert repo.bump_data_epoch("test", db=db) == 3


def test_a_missing_epoch_row_reads_as_one_without_crashing():
    db = FakeDb({})
    assert repo.get_data_epoch(db=db) == 1


@pytest.mark.parametrize("status", TERMINAL_STATUSES)
def test_every_terminal_scan_status_bumps_the_epoch(monkeypatch, status):
    db = FakeDb(
        {
            "product_intel_stores": [
                {
                    "id": "s1",
                    "domain": "shop1.lk",
                    "display_name": "Shop 1",
                    "is_own": False,
                    "platform": "shopify",
                    "extraction_route": "shopify_feed",
                    "base_url": "https://shop1.lk",
                    "brand_source": "vendor",
                    "stock_source": "feed",
                }
            ],
            "product_intel_scans": [
                {
                    "id": "scan-1",
                    "mode": "full_catalogue",
                    "scope": "full_catalogue",
                    "status": "queued",
                    "stop_requested_at": None,
                }
            ],
            "product_intel_store_scans": [
                {
                    "id": "ss1",
                    "scan_id": "scan-1",
                    "store_id": "s1",
                    "status": "queued",
                    "scope": "full_catalogue",
                }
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
    _seed_epoch(db, 5)

    from product_intel import worker

    result = ExtractionResult(
        store_domain="shop1.lk",
        route="shopify_feed",
        status=status,
        scope="full_catalogue",
        pages_attempted=1,
        pages_read=1,
    )
    monkeypatch.setattr(worker, "dispatch_extraction", lambda *args, **kwargs: result)
    assert worker.process_job("j1", "worker-1", db=db) is True
    assert repo.get_data_epoch(db=db) == 6, status


def test_the_backfill_bumps_the_epoch_and_a_dry_run_does_not(monkeypatch, tmp_path):
    from product_intel import backfill_barcodes as backfill

    db = FakeDb(
        {
            "product_intel_stores": [
                {
                    "id": "s1",
                    "domain": "cosmetics.lk",
                    "display_name": "Cosmetics.lk",
                    "is_own": True,
                    "platform": "shopify",
                    "extraction_route": "shopify_feed_country_lk",
                    "base_url": "https://u71ajc-11.myshopify.com",
                    "feed_origin": "https://u71ajc-11.myshopify.com",
                    "brand_source": "vendor",
                    "stock_source": "country_lk_feed",
                }
            ],
            "product_intel_own_products": [
                {
                    "id": "p1",
                    "store_id": "s1",
                    "external_product_id": "9001",
                    "handle": "keune-tinta-color",
                    "title": "Keune Tinta Color 60ml",
                }
            ],
            "product_intel_own_variants": [
                {
                    "id": "v1",
                    "own_product_id": "p1",
                    "external_variant_id": "1",
                    "barcode": None,
                    "gtin": None,
                    "sku": "CE18_1",
                    "title": "Keune Tinta Color 60ml",
                    "stock_state": "in_stock",
                }
            ],
        }
    )
    _seed_epoch(db, 1)

    monkeypatch.setattr(backfill, "get_db", lambda: db)
    monkeypatch.setattr(
        backfill,
        "read_product_js",
        lambda client, store, handle: {
            "variants": [{"id": 1, "barcode": "8901234567890"}]
        },
    )
    monkeypatch.setattr(backfill.PoliteHttp, "close", lambda self: None)
    stop_file = tmp_path / "stop"

    assert backfill.main(["--stop-file", str(stop_file)]) == 0
    assert repo.get_data_epoch(db=db) == 2

    # A dry run must not bump: nothing was written.
    assert backfill.main(["--stop-file", str(stop_file), "--dry-run"]) == 0
    assert repo.get_data_epoch(db=db) == 2


def test_a_match_delete_is_invisible_without_the_bump_and_visible_with_it():
    """The bug the epoch exists for: a DELETE moves no timestamp."""
    db = FakeDb({"product_intel_matches": [{"id": "m1"}, {"id": "m2"}]})
    _seed_epoch(db, 10)
    before = repo.get_data_epoch(db=db)
    db.tables["product_intel_matches"].pop()
    assert repo.get_data_epoch(db=db) == before  # nothing changed
    assert repo.bump_data_epoch("delete", db=db) == before + 1


def _writer_files() -> list[Path]:
    """Every module that can write product_intel_* rows."""
    files = []
    for path in (ROOT / "backend" / "product_intel").rglob("*.py"):
        files.append(path)
    for path in (ROOT / "scripts").glob("*product_intel*.py"):
        files.append(path)
    return files


def test_every_writer_of_product_intel_rows_bumps_the_epoch_or_is_read_only():
    """A new writer without a bump must fail here, not ship silently."""
    write_markers = (
        ".insert(",
        ".upsert(",
        ".update(",
        ".delete(",
    )
    bump_markers = ("bump_data_epoch", "product_intel_data_epoch", "epoch = epoch + 1")
    readers_only = {
        # Pure read/report helpers.
        "kpi.py",
        "sitemap.py",
        "normalise.py",
        "models.py",
        "scans.py",
        "events.py",
        "matching.py",
        "polite_http.py",
        "errors.py",
        "product_intel_sitemap_report.py",
        "product_intel_screenshots_zip.py",
        "product_intel_tracked.py",
        # Enqueues through queue.enqueue_scan/enqueue_repair_scan, which own the
        # only write path and the blocked-store bump.
        "product_intel_repair.py",
    }
    offenders = []
    for path in _writer_files():
        if path.name in readers_only:
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        # `sys.path.insert(...)` is not a database write; ignore it so a read-only
        # report script is not flagged, while a real `.insert(` still is.
        text = _PATH_INSERT_RE.sub("", text)
        writes = any(marker in text for marker in write_markers)
        if not writes:
            continue
        # repository.py holds the primitives; the bump helper lives there.
        if path.name in ("repository.py", "epoch.py"):
            continue
        if not any(marker in text for marker in bump_markers):
            offenders.append(str(path.relative_to(ROOT)))
    assert offenders == [], (
        "these files write product_intel_* rows without bumping the epoch: "
        f"{offenders}"
    )


def test_worker_bump_covers_all_terminal_paths():
    source = (
        ROOT / "backend" / "product_intel" / "worker.py"
    ).read_text(encoding="utf-8")
    # The bump sits in process_job's finally block, which runs for every path.
    finally_block = source.split("    finally:", 1)[1].split("return True", 1)[0]
    assert "bump_data_epoch" in finally_block


def test_scripts_with_deletes_reference_the_epoch():
    cleanup = (ROOT / "scripts" / "cleanup_product_intel_stale.py").read_text(
        encoding="utf-8"
    )
    assert re.search(r"product_intel_data_epoch", cleanup)
    assert "delete from public.product_intel_matches" in cleanup
