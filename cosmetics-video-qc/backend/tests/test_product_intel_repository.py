"""Phase B data-layer tests for Product Intel.

No database and no network: every call goes through the in-memory fake whose
query shapes mirror the Supabase client used in production.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from product_intel import repository as repo
from tests.product_intel_fake_db import FakeDb, claim_next_product_intel_job


def _scan(status="queued", **overrides):
    row = {
        "id": "scan-1",
        "mode": "full_catalogue",
        "scope": "full_catalogue",
        "status": status,
        "stop_requested_at": None,
        "stop_requested_by": None,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    row.update(overrides)
    return row


def _store_scan(store_id, status, **overrides):
    row = {
        "id": f"store-scan-{store_id}",
        "scan_id": "scan-1",
        "store_id": store_id,
        "status": status,
        "scope": "full_catalogue",
    }
    row.update(overrides)
    return row


def test_create_scan_inserts_parent_and_every_store_row():
    db = FakeDb({"product_intel_scans": [], "product_intel_store_scans": []})
    parent = repo.create_scan(
        _scan(),
        [
            {"scan_id": "scan-1", "store_id": "s1", "status": "queued", "scope": "full_catalogue"},
            {"scan_id": "scan-1", "store_id": "s2", "status": "queued", "scope": "full_catalogue"},
        ],
        db=db,
    )
    assert parent["id"] == "scan-1"
    assert len(db.tables["product_intel_store_scans"]) == 2


def test_create_scan_job_duplicate_is_a_normal_refusal():
    class DuplicateDb(FakeDb):
        def table(self, name):
            query = super().table(name)
            if name == repo.JOBS:
                def raise_duplicate():
                    raise RuntimeError("duplicate key value violates unique constraint")

                query.execute = raise_duplicate
            return query

    assert repo.create_scan_job({"scan_id": "scan-1", "store_id": "s1"}, db=DuplicateDb()) is None


def test_finalize_scan_complete_when_every_store_completed():
    db = FakeDb(
        {
            "product_intel_scans": [_scan("running")],
            "product_intel_store_scans": [
                _store_scan("s1", "complete"),
                _store_scan("s2", "complete"),
            ],
        }
    )
    result = repo.finalize_scan("scan-1", db=db)
    assert result["status"] == "complete"
    assert result["finished_at"]


def test_finalize_scan_partial_when_a_store_was_not_checked():
    db = FakeDb(
        {
            "product_intel_scans": [_scan("running")],
            "product_intel_store_scans": [
                _store_scan("s1", "complete"),
                _store_scan("s2", "not_checked"),
            ],
        }
    )
    assert repo.finalize_scan("scan-1", db=db)["status"] == "partial"


def test_finalize_scan_stopped_marks_a_stopped_scan():
    db = FakeDb(
        {
            "product_intel_scans": [
                _scan("running", stop_requested_at=datetime.now(timezone.utc).isoformat())
            ],
            "product_intel_store_scans": [_store_scan("s1", "partial")],
        }
    )
    assert repo.finalize_scan("scan-1", db=db)["status"] == "stopped"


def test_finalize_scan_failed_when_every_store_failed_or_blocked():
    db = FakeDb(
        {
            "product_intel_scans": [_scan("running")],
            "product_intel_store_scans": [
                _store_scan("s1", "failed"),
                _store_scan("s2", "blocked"),
            ],
        }
    )
    assert repo.finalize_scan("scan-1", db=db)["status"] == "failed"


def test_finalize_scan_waits_while_a_store_is_still_running():
    db = FakeDb(
        {
            "product_intel_scans": [_scan("running")],
            "product_intel_store_scans": [
                _store_scan("s1", "complete"),
                _store_scan("s2", "running"),
            ],
        }
    )
    assert repo.finalize_scan("scan-1", db=db) is None


def test_request_scan_stop_marks_parent_and_active_jobs():
    db = FakeDb(
        {
            "product_intel_scans": [_scan("running")],
            "product_intel_scan_jobs": [
                {"id": "j1", "scan_id": "scan-1", "status": "queued", "cancel_requested": False},
                {"id": "j2", "scan_id": "scan-1", "status": "running", "cancel_requested": False},
                {"id": "j3", "scan_id": "other", "status": "queued", "cancel_requested": False},
            ],
        }
    )
    result = repo.request_scan_stop("scan-1", "user-1", db=db)
    assert result["stop_requested_by"] == "user-1"
    jobs = {row["id"]: row for row in db.tables["product_intel_scan_jobs"]}
    assert jobs["j1"]["cancel_requested"] is True
    assert jobs["j2"]["cancel_requested"] is True
    assert jobs["j3"]["cancel_requested"] is False


def test_claim_next_job_uses_the_new_rpc_only():
    db = FakeDb(
        {
            "product_intel_scan_jobs": [
                {"id": "j1", "scan_id": "scan-1", "store_id": "s1", "status": "queued"},
            ]
        }
    )
    db.rpc_handlers["claim_next_product_intel_job"] = claim_next_product_intel_job
    claimed = repo.claim_next_job("worker-1", db=db)
    assert claimed["id"] == "j1"
    assert claimed["worker_id"] == "worker-1"
    assert db.tables["product_intel_scan_jobs"][0]["status"] == "running"


def test_finish_job_is_scoped_to_the_owning_worker():
    db = FakeDb(
        {
            "product_intel_scan_jobs": [
                {"id": "j1", "worker_id": "worker-1", "status": "running"},
                {"id": "j2", "worker_id": "worker-2", "status": "running"},
            ]
        }
    )
    assert repo.finish_job("j1", "worker-1", "complete", db=db) is True
    assert db.tables["product_intel_scan_jobs"][0]["status"] == "complete"
    assert db.tables["product_intel_scan_jobs"][1]["status"] == "running"


def test_upsert_offer_updates_by_store_product_and_variant_key():
    db = FakeDb({"product_intel_offers": []})
    first = repo.upsert_offer(
        {
            "store_id": "s1",
            "external_product_id": "p1",
            "variant_key": "v1",
            "title": "A",
            "effective_price_lkr": 1000,
        },
        db=db,
    )
    second = repo.upsert_offer(
        {
            "store_id": "s1",
            "external_product_id": "p1",
            "variant_key": "v1",
            "title": "A",
            "effective_price_lkr": 1100,
        },
        db=db,
    )
    assert first["id"] == second["id"]
    assert len(db.tables["product_intel_offers"]) == 1
    assert db.tables["product_intel_offers"][0]["effective_price_lkr"] == 1100


def test_thumbnail_upsert_uses_the_entity_conflict_key():
    db = FakeDb({"product_intel_thumbnails": []})
    repo.upsert_thumbnail(
        {"own_product_id": "own-1", "storage_key": "a", "source_url": "u"},
        db=db,
    )
    repo.upsert_thumbnail(
        {"own_product_id": "own-1", "storage_key": "b", "source_url": "u"},
        db=db,
    )
    assert len(db.tables["product_intel_thumbnails"]) == 1
    assert db.tables["product_intel_thumbnails"][0]["storage_key"] == "b"


def test_review_decision_keeps_only_the_user_id():
    db = FakeDb({"product_intel_review_decisions": []})
    repo.record_review_decision(
        {
            "match_id": "m1",
            "decision": "confirm",
            "previous_state": "pending",
            "evidence_snapshot": {"barcode": "123"},
            "reviewer_id": "user-1",
            "note": "checked",
        },
        db=db,
    )
    row = db.tables["product_intel_review_decisions"][0]
    assert row["reviewer_id"] == "user-1"
    assert "reviewer_email" not in row


def test_spend_since_sums_actual_then_estimated():
    now = datetime.now(timezone.utc)
    db = FakeDb(
        {
            "product_intel_spend_ledger": [
                {"status": "completed", "actual_usd": 0.25, "created_at": now.isoformat()},
                {"status": "started", "estimated_usd": 0.10, "created_at": now.isoformat()},
                {
                    "status": "completed",
                    "actual_usd": 5.0,
                    "created_at": (now - timedelta(days=2)).isoformat(),
                },
            ]
        }
    )
    cutoff = (now - timedelta(hours=1)).isoformat()
    assert repo.spend_since(cutoff, db=db) == 0.35


def test_list_stores_can_exclude_disabled_rows():
    db = FakeDb(
        {
            "product_intel_stores": [
                {"id": "s1", "domain": "a.lk", "is_enabled": True},
                {"id": "s2", "domain": "b.lk", "is_enabled": False},
            ]
        }
    )
    assert [row["domain"] for row in repo.list_stores(db=db)] == ["a.lk"]
    assert len(repo.list_stores(enabled_only=False, db=db)) == 2


def test_last_complete_full_scan_ignores_a_newer_blocked_scan():
    db = FakeDb(
        {
            "product_intel_store_scans": [
                _store_scan(
                    "s1",
                    "blocked",
                    scan_id="scan-3",
                    finished_at="2026-12-03T00:00:00+00:00",
                    records_read=796,
                ),
                _store_scan(
                    "s1",
                    "complete",
                    scan_id="scan-2",
                    finished_at="2026-11-26T00:00:00+00:00",
                    records_read=4072,
                    pages_read=16,
                ),
                _store_scan(
                    "s1",
                    "partial",
                    scan_id="scan-1",
                    finished_at="2026-11-20T00:00:00+00:00",
                    records_read=10,
                ),
            ]
        }
    )
    row = repo.last_complete_full_scan("s1", db=db)
    assert row is not None
    assert row["scan_id"] == "scan-2"
    assert row["records_read"] == 4072


def test_last_complete_full_scan_can_exclude_the_current_scan():
    db = FakeDb(
        {
            "product_intel_store_scans": [
                _store_scan("s1", "complete", scan_id="scan-2", finished_at="2026-11-26"),
            ]
        }
    )
    assert repo.last_complete_full_scan("s1", before_scan_id="scan-2", db=db) is None
