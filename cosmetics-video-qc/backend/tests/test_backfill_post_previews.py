"""P-IMG: re-cache post thumbnails from stored live URLs without an Apify call."""

from __future__ import annotations

from unittest.mock import patch

from db import backfill_post_previews as backfill


class _FakeDb:
    def __init__(self, rows):
        self.rows = rows
        self.updates = []
        self._limit = None
        self._start = 0
        self._end = None
        self._platform = None
        self._payload = None

    def table(self, _name):
        return self

    def select(self, *_args, **_kwargs):
        return self

    def order(self, *_args, **_kwargs):
        return self

    def limit(self, value):
        self._limit = value
        return self

    def range(self, start, end):
        self._start = start
        self._end = end
        return self

    def eq(self, column, value):
        if column == "platform":
            self._platform = value
        return self

    def update(self, payload):
        self._payload = payload
        return self

    def execute(self):
        if self._payload is not None:
            self.updates.append(self._payload)
            self._payload = None
            return type("R", (), {"data": []})()
        rows = list(self.rows)
        if self._platform:
            rows = [row for row in rows if row.get("platform") == self._platform]
        end = None if self._end is None else self._end + 1
        rows = rows[self._start:end]
        return type("R", (), {"data": rows[: self._limit or len(rows)]})()


def _row(**overrides):
    row = {
        "id": "post-1",
        "platform": "tiktok",
        "competitor_name": "Janet",
        "post_url": "https://www.tiktok.com/@janet/video/1",
        "thumbnail_url": "https://p16-sign.tiktokcdn.com/cover.jpg",
        "preview_cache_key": "competitor-posts/previews/old.jpg",
        "preview_cache_url": "https://storage/old.jpg",
        "thumbnail_cache_status": "cached",
        "posted_at": "2026-11-01T00:00:00Z",
        "post_date": "2026-11-01",
    }
    row.update(overrides)
    return row


def test_candidates_need_a_live_non_video_thumbnail():
    rows = [
        _row(id="ok"),
        _row(id="no-url", thumbnail_url=None),
        _row(id="video", thumbnail_url="https://cdn/clip.mp4"),
    ]
    assert [row["id"] for row in backfill.candidates(rows)] == ["ok"]


def test_dry_run_writes_nothing():
    db = _FakeDb([_row()])
    with patch.object(backfill, "cache_post_thumbnail") as cache:
        result = backfill.backfill(db, apply=False)
        cache.assert_not_called()
    assert result == {
        "scanned": 1, "live_rows": 1, "candidates": 1, "cached": 0,
        "skipped": 0, "failed": 0, "applied": False,
    }
    assert db.updates == []


def test_apply_skips_an_object_that_still_exists_and_recaches_a_missing_one():
    present = _row(id="present", preview_cache_key="competitor-posts/previews/present.jpg")
    missing = _row(id="missing", preview_cache_key="competitor-posts/previews/missing.jpg")
    fresh = _row(
        id="fresh", preview_cache_key=None,
        thumbnail_url="https://p16-sign.tiktokcdn.com/new.jpg",
    )
    db = _FakeDb([present, missing, fresh])

    def exists(key):
        return key.endswith("present.jpg")

    def cache(row):
        return {
            "preview_cache_key": f"competitor-posts/previews/{row['id']}.jpg",
            "preview_cache_url": f"https://storage/{row['id']}.jpg",
            "thumbnail_cache_status": "cached",
        }

    result = backfill.backfill(db, apply=True, cache=cache, object_exists=exists)
    assert result["candidates"] == 2
    assert result["skipped"] == 1
    assert result["cached"] == 2
    assert result["failed"] == 0
    assert len(db.updates) == 2
    assert {patch["preview_cache_key"] for patch in db.updates} == {
        "competitor-posts/previews/missing.jpg",
        "competitor-posts/previews/fresh.jpg",
    }
    assert all(patch["thumbnail_cache_status"] == "cached" for patch in db.updates)


def test_a_failed_download_marks_the_row_for_the_next_attempt():
    db = _FakeDb([_row(id="gone")])
    result = backfill.backfill(
        db,
        apply=True,
        cache=lambda _row: {"thumbnail_cache_status": "failed", "thumbnail_retry_at": "2026-11-14T00:00:00Z"},
        object_exists=lambda _key: False,
    )
    assert result["failed"] == 1
    assert db.updates == [{
        "thumbnail_cache_status": "failed",
        "thumbnail_retry_at": "2026-11-14T00:00:00Z",
    }]


def test_platform_filter_reaches_the_query():
    db = _FakeDb([_row(id="tt", platform="tiktok"), _row(id="ig", platform="instagram")])
    result = backfill.backfill(db, platform="instagram", apply=False)
    assert result["candidates"] == 1


def test_main_keeps_signed_cdn_urls_out_of_httpx_logs(monkeypatch):
    import logging

    monkeypatch.setattr("db.client.get_db", lambda: _FakeDb([]))
    assert backfill.main(["--limit", "1"]) == 0
    assert logging.getLogger("httpx").level >= logging.WARNING
    assert logging.getLogger("httpcore").level >= logging.WARNING
