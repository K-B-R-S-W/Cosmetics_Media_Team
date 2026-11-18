"""P4.2 STEP 2c — the backfill CLI: only rows with a live poster and no cached copy."""

from __future__ import annotations

from db import backfill_preview_cache as backfill


class FakeQuery:
    def __init__(self, db, name):
        self.db = db
        self.name = name
        self.op = None
        self.payload = None

    def select(self, *args, **kwargs):
        return self

    def order(self, *args, **kwargs):
        return self

    def limit(self, value):
        self.db.limit = value
        return self

    def update(self, payload):
        self.op = "update"
        self.payload = payload
        return self

    def eq(self, column, value):
        self.db.eq.append((column, value))
        return self

    def execute(self):
        if self.op == "update":
            self.db.updated.append(self.payload)
            return type("R", (), {"data": []})()
        return type("R", (), {"data": list(self.db.rows) })()


class FakeDb:
    def __init__(self, rows):
        self.rows = rows
        self.updated = []
        self.eq = []
        self.limit = None

    def table(self, name):
        return FakeQuery(self, name)


ROW_WITH_POSTER = {
    "id": "ad-1",
    "competitor_name": "Spa Ceylon",
    "platform": "meta",
    "ad_archive_id": "2001",
    "metrics": {},
    "raw_json": {"snapshot": {"videos": [{"videoPreviewImageUrl": "https://scontent.xx.fbcdn.net/p.jpg"}]}},
    "last_seen_at": "2026-11-05T03:00:00Z",
}
ROW_ALREADY_CACHED = {
    **ROW_WITH_POSTER,
    "id": "ad-2",
    "ad_archive_id": "2002",
    "metrics": {"preview_cache_key": "competitor-ads/previews/2002-x.jpg"},
}
ROW_WITHOUT_POSTER = {
    "id": "ad-3",
    "competitor_name": "Janet",
    "platform": "meta",
    "ad_archive_id": "2003",
    "metrics": {},
    "raw_json": {"snapshot": {}},
    "last_seen_at": "2026-11-04T03:00:00Z",
}


def test_only_rows_with_a_live_poster_and_no_cache_are_candidates():
    todo = backfill.candidates([ROW_WITH_POSTER, ROW_ALREADY_CACHED, ROW_WITHOUT_POSTER])
    assert [row["id"] for row in todo] == ["ad-1"]


def test_a_dry_run_writes_nothing():
    db = FakeDb([ROW_WITH_POSTER])
    result = backfill.backfill(db, apply=False, cache=lambda row: {"preview_cache_key": "k"})
    assert result["candidates"] == 1
    assert result["cached"] == 0
    assert db.updated == []


def test_apply_merges_the_key_into_metrics_without_touching_the_id():
    db = FakeDb([ROW_WITH_POSTER])
    result = backfill.backfill(
        db, apply=True,
        cache=lambda row: {"preview_cache_key": "competitor-ads/previews/2001-y.jpg", "preview_cache_url": "https://x"},
    )
    assert result["cached"] == 1
    assert db.updated[0]["metrics"]["preview_cache_key"] == "competitor-ads/previews/2001-y.jpg"
    assert "id" not in db.updated[0]
    assert db.eq == [("id", "ad-1")]


def test_a_deleted_cache_object_is_repaired_again():
    db = FakeDb([ROW_ALREADY_CACHED])
    result = backfill.backfill(
        db, apply=True,
        object_exists=lambda key: False,
        cache=lambda row: {
            "preview_cache_key": "competitor-ads/previews/2002-new.jpg",
            "preview_cache_url": "https://x",
        },
    )
    assert result["candidates"] == 1
    assert result["cached"] == 1
    assert db.updated[0]["metrics"]["preview_cache_key"].endswith("2002-new.jpg")


def test_an_existing_cache_object_is_left_alone():
    db = FakeDb([ROW_ALREADY_CACHED])
    result = backfill.backfill(
        db, apply=False,
        object_exists=lambda key: True,
        cache=lambda row: {"preview_cache_key": "should-not-run"},
    )
    assert result["candidates"] == 0
    assert result["already_present"] == 1


def test_a_failed_cache_is_counted_and_not_written():
    db = FakeDb([ROW_WITH_POSTER])
    result = backfill.backfill(db, apply=True, cache=lambda row: {})
    assert result["failed"] == 1
    assert db.updated == []


def test_main_keeps_signed_cdn_urls_out_of_httpx_logs(monkeypatch):
    import logging

    monkeypatch.setattr(backfill, "get_db", lambda: FakeDb([]))
    assert backfill.main(["--limit", "1"]) == 0
    assert logging.getLogger("httpx").level >= logging.WARNING
    assert logging.getLogger("httpcore").level >= logging.WARNING
