"""P9 STEP 3 — reel thumbnails: retry, fallback, the gap backfill and the lifecycle check."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import httpx

from competitors import ingest_competitor as ingest
from competitors import preview_cache
from db import backfill_post_media as backfill

POST = {
    "id": "post-1",
    "platform": "tiktok",
    "competitor_name": "orion xo",
    "post_url": "https://www.tiktok.com/@orionxo/video/1",
    "thumbnail_url": "https://p16-sign.tiktokcdn.com/thumb.jpg",
    "media_type": "reel",
}


# ---------------------------------------------------------------- retry (3a) ---

def test_a_connection_error_is_retried_then_succeeds():
    calls = {"n": 0}
    sleeps: list[float] = []

    def flaky(_url):
        calls["n"] += 1
        if calls["n"] < 3:
            raise httpx.ConnectError("boom")
        return b"jpeg", "image/jpeg"

    class _Client:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def get(self, _url):
            payload = flaky(_url)
            return type("R", (), {"status_code": 200, "headers": {"content-type": payload[1]}, "content": payload[0]})()

    with patch("httpx.Client", return_value=_Client()):
        result = preview_cache.download_image("https://x/thumb.jpg", sleep=sleeps.append)
    assert result == (b"jpeg", "image/jpeg")
    assert calls["n"] == 3
    assert len(sleeps) == 2  # two short backoffs, no more


def test_three_failures_return_none_and_never_raise():
    sleeps: list[float] = []

    class _Client:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def get(self, _url):
            raise httpx.ConnectError("boom")

    with patch("httpx.Client", return_value=_Client()):
        assert preview_cache.download_image("https://x/thumb.jpg", sleep=sleeps.append) is None
    assert len(sleeps) == 2


def test_a_404_is_not_retried():
    calls = {"n": 0}

    class _Client:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def get(self, _url):
            calls["n"] += 1
            return type("R", (), {"status_code": 404, "headers": {}, "content": b""})()

    with patch("httpx.Client", return_value=_Client()):
        assert preview_cache.download_image("https://x/thumb.jpg", sleep=lambda _s: None) is None
    assert calls["n"] == 1


def test_a_failed_cache_keeps_the_live_url_and_marks_the_row_for_retry():
    result = preview_cache.cache_post_thumbnail(
        POST, download=lambda _url: None, store=lambda *_a: {"preview_cache_key": "k"},
    )
    assert result.get("thumbnail_cache_status") == "failed"
    assert result.get("thumbnail_retry_at")
    assert "preview_cache_key" not in result


def test_a_successful_cache_is_marked_cached():
    result = preview_cache.cache_post_thumbnail(
        POST, download=lambda _url: (b"jpeg", "image/jpeg"), store=lambda *_a: {"preview_cache_key": "k"},
    )
    assert result["thumbnail_cache_status"] == "cached"
    assert result["preview_cache_key"] == "k"


def test_a_cache_key_whose_object_is_gone_is_reported():
    with patch("storage.s3.is_configured", return_value=True), \
         patch("storage.s3.exists", return_value=False):
        assert preview_cache.cached_object_exists("competitor-posts/previews/x.jpg") is False
    with patch("storage.s3.is_configured", return_value=False):
        assert preview_cache.cached_object_exists("competitor-posts/previews/x.jpg") is None
    assert preview_cache.cached_object_exists(None) is None


# ------------------------------------------------------------- lifecycle (3d) ---

def _rules(prefix="", days=14):
    return {"Rules": [{"ID": "expire-objects-14-days", "Status": "Enabled",
                       "Filter": {"Prefix": prefix}, "Expiration": {"Days": days}}]}


def test_lifecycle_check_reports_the_previews_as_exposed():
    with patch("storage.s3.is_configured", return_value=True), \
         patch("storage.s3.get_client") as client, \
         patch("storage.s3.bucket_name", return_value="b"):
        client.return_value.get_bucket_lifecycle_configuration.return_value = _rules()
        status = preview_cache.lifecycle_status()
    assert status["exposed"] is True
    assert status["rules"][0]["covers_previews"] == list(preview_cache.PREVIEW_PREFIXES)


def test_lifecycle_check_is_clean_when_the_previews_are_exempt():
    with patch("storage.s3.is_configured", return_value=True), \
         patch("storage.s3.get_client") as client, \
         patch("storage.s3.bucket_name", return_value="b"):
        client.return_value.get_bucket_lifecycle_configuration.return_value = _rules(prefix="uploads/")
        status = preview_cache.lifecycle_status()
    assert status["exposed"] is False


def test_lifecycle_check_never_raises():
    with patch("storage.s3.is_configured", return_value=True), \
         patch("storage.s3.get_client") as client, \
         patch("storage.s3.bucket_name", return_value="b"):
        client.return_value.get_bucket_lifecycle_configuration.side_effect = RuntimeError("denied")
        status = preview_cache.lifecycle_status()
    assert status["exposed"] is None
    assert "denied" in status["message"]


# ---------------------------------------------------------------- gap mode (3b) ---

def _post_row(platform="tiktok", days_ago=1, thumbnail="https://x/t.jpg", caption="hi"):
    stamp = (datetime.now(timezone.utc) - timedelta(days=days_ago)).isoformat()
    return {
        "id": f"{platform}-{days_ago}",
        "competitor_name": "orion xo",
        "platform": platform,
        "media_type": "reel",
        "thumbnail_url": thumbnail,
        "preview_cache_key": None,
        "preview_cache_url": None,
        "caption": caption,
        "posted_at": stamp,
        "post_date": stamp[:10],
        "thumbnail_cache_status": None,
    }


class _RowsDb:
    def __init__(self, rows):
        self.rows = rows
        self._platform = None

    def table(self, _name):
        return self

    def select(self, *_a, **_k):
        return self

    def order(self, *_a, **_k):
        return self

    def eq(self, column, value):
        if column == "platform":
            self._platform = value
        return self

    def range(self, start, end):
        self._range = (start, end)
        return self

    def execute(self):
        rows = [r for r in self.rows if not self._platform or r["platform"] == self._platform]
        start, end = self._range
        return type("R", (), {"data": rows[start:end + 1]})()


def test_gap_mode_counts_missing_thumbnails_inside_the_window():
    rows = [
        _post_row(thumbnail=None, caption="x"),          # needs a thumbnail
        _post_row(thumbnail="https://x/t.jpg", caption=""),  # needs a caption
        _post_row(thumbnail="https://x/t.jpg", caption="ok"),  # complete
        _post_row(thumbnail=None, caption="x", days_ago=400),  # outside 120 days
    ]
    with patch("db.client.get_db", return_value=_RowsDb(rows)):
        gaps = backfill.missing_posts(120, "all")
    assert gaps["tiktok"]["missing"] == 2
    assert gaps["tiktok"]["no_thumbnail"] == 1
    assert gaps["tiktok"]["no_caption"] == 1
    assert gaps["tiktok"]["outside_window"] == 1


def test_gap_estimate_is_per_platform_and_never_exceeds_the_scan_window():
    gaps = {
        "tiktok": {"missing": 2, "no_thumbnail": 2, "no_caption": 0, "outside_window": 0,
                   "undated": 0, "targets": ["orion xo"]},
        "instagram": {"missing": 100, "no_thumbnail": 100, "no_caption": 0, "outside_window": 0,
                      "undated": 0, "targets": ["a", "b"]},
    }
    estimate = backfill.gap_estimate(gaps, limit=25)
    assert estimate["tiktok"]["scan_posts"] == 2
    assert estimate["instagram"]["scan_posts"] == 50
    assert estimate["instagram"]["usd"] > estimate["tiktok"]["usd"]


def test_gap_mode_dry_run_spends_nothing(monkeypatch, capsys):
    import sys

    monkeypatch.setattr(
        backfill, "missing_posts",
        lambda *_a, **_k: {"tiktok": {"missing": 3, "no_thumbnail": 3, "no_caption": 0,
                                     "outside_window": 2, "undated": 0, "targets": ["orion xo"]}},
    )
    monkeypatch.setattr(backfill, "_targets", lambda _p: (_ for _ in ()).throw(AssertionError("must not run")))
    monkeypatch.setattr(sys, "argv", ["backfill_post_media"])
    with patch.object(backfill, "ingest_competitor") as ingest_call:
        assert backfill.main() == 0
        ingest_call.assert_not_called()
    out = capsys.readouterr().out
    assert "Dry run only" in out
    assert "outside the window: 2" in out


def test_gap_mode_apply_stops_at_the_hard_cap(monkeypatch, capsys):
    import sys

    monkeypatch.setattr(
        backfill, "missing_posts",
        lambda *_a, **_k: {"facebook": {"missing": 9, "no_thumbnail": 9, "no_caption": 0,
                                        "outside_window": 0, "undated": 0, "targets": ["A", "B", "C"]}},
    )
    monkeypatch.setattr(backfill, "_targets", lambda _p: [
        {"platform": "facebook", "handle": "a", "name": "A"},
        {"platform": "facebook", "handle": "b", "name": "B"},
        {"platform": "facebook", "handle": "c", "name": "C"},
    ])
    monkeypatch.setattr(sys, "argv", ["backfill_post_media", "--apply", "--limit", "1", "--budget-usd", "0.006"])
    with patch.object(backfill, "ingest_competitor", return_value={"added": 1, "error": None}) as ingest_call:
        assert backfill.main() == 0
        assert ingest_call.call_count == 1
    assert "STOP" in capsys.readouterr().out


# ------------------------------------------------------- posted_at fill (3c) ---

class _MergeDb:
    def __init__(self, existing):
        self.existing = existing
        self.updates = []

    def table(self, _name):
        return self

    def select(self, *_args, **_kwargs):
        return self

    def in_(self, _column, values):
        self._values = values
        return self

    def update(self, payload):
        self._payload = payload
        return self

    def eq(self, *_args, **_kwargs):
        return self

    def execute(self):
        if hasattr(self, "_payload"):
            self.updates.append(self._payload)
            return type("R", (), {"data": []})()
        return type("R", (), {"data": list(self.existing) if True else []})()


def test_a_null_posted_at_is_filled_from_the_post_date():
    existing = {
        "id": "old", "post_url": POST["post_url"], "thumbnail_url": POST["thumbnail_url"],
        "media_urls": [], "media_type": "reel", "preview_cache_key": "k", "preview_cache_url": "u",
        "caption": "already here", "likes": 1, "comments": 0, "shares": 0, "views": 5, "saves": 0,
        "duration_seconds": 3, "content_type": "video", "product_category": "skincare",
        "hashtags": ["a"], "posted_at": None, "post_date": "2026-11-06",
        "thumbnail_cache_status": "cached",
    }
    db = _MergeDb([existing])
    merged = ingest._merge_existing_post(db, existing, {**POST, "posted_at": None, "post_date": "2026-11-06"}, POST["post_url"])
    assert merged is True
    assert db.updates[0]["posted_at"] == "2026-11-06"
    # A non-empty posted_at is never rewritten.
    existing["posted_at"] = "2026-10-01T10:00:00Z"
    db2 = _MergeDb([existing])
    ingest._merge_existing_post(db2, existing, {**POST, "posted_at": "2026-12-01T00:00:00Z"}, POST["post_url"])
    assert "posted_at" not in (db2.updates[0] if db2.updates else {})


def test_a_failed_thumbnail_row_is_retried_and_a_cached_row_is_not():
    failed = {
        "id": "f", "post_url": POST["post_url"], "thumbnail_url": POST["thumbnail_url"],
        "media_urls": [], "media_type": "reel", "preview_cache_key": None, "preview_cache_url": None,
        "caption": "c", "likes": 1, "comments": 0, "shares": 0, "views": 5, "saves": 0,
        "duration_seconds": 3, "content_type": "video", "product_category": "skincare",
        "hashtags": ["a"], "posted_at": "2026-11-01T00:00:00Z", "post_date": "2026-11-01",
        "thumbnail_cache_status": "failed",
    }
    with patch.object(ingest, "cache_post_thumbnail", return_value={
        "preview_cache_key": "competitor-posts/previews/f.jpg",
        "preview_cache_url": "https://storage/f.jpg",
        "thumbnail_cache_status": "cached",
    }) as cache:
        ingest._merge_existing_post(_MergeDb([failed]), failed, POST, POST["post_url"])
        assert cache.call_count == 1

    cached = {**failed, "preview_cache_key": "k", "thumbnail_cache_status": "cached"}
    with patch.object(ingest, "cache_post_thumbnail") as cache:
        ingest._merge_existing_post(_MergeDb([cached]), cached, POST, POST["post_url"])
        cache.assert_not_called()


# ------------------------------------------------- duplicate reel URLs (3c) ---

def test_facebook_reel_urls_collapse_to_one_form():
    from competitors.apify_client import _canonical_post_url

    assert _canonical_post_url("https://facebook.com/reel/1553630049907952/") == \
        _canonical_post_url("https://www.facebook.com/reel/1553630049907952")
    assert _canonical_post_url("https://m.facebook.com/reel/1/?ref=x") == "https://www.facebook.com/reel/1/"
    # Other platforms are never rewritten.
    assert _canonical_post_url("https://www.tiktok.com/@x/video/1") == "https://www.tiktok.com/@x/video/1"
    assert _canonical_post_url("") == ""


def test_the_facebook_row_with_a_date_gets_a_posted_at():
    from competitors.apify_client import _normalize_facebook

    post = _normalize_facebook({
        "topLevelReelUrl": "https://facebook.com/reel/1553630049907952/",
        "time": "2026-11-09T04:00:32.000Z",
        "playCountRounded": 624,
    }, "Janet")
    assert post["posted_at"] == "2026-11-09T04:00:32.000Z"
    assert post["post_url"] == "https://www.facebook.com/reel/1553630049907952/"
