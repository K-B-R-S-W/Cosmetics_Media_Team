"""P18 follow-ups — resume matching and save-before-classify.

The resume rule used to compare the brand name with competitor_account_snapshots.competitor_name,
which stores the handle/URL, so it never matched and every rerun paid again. The ingest also
classified before saving, so a Gemini stall lost an already-paid fetch. These tests pin both.
"""
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from competitors.ingest_competitor import (
    _already_snapshotted_today,
    _normalise_account_key,
    ingest_competitor,
)


def test_normalise_handle_and_url_forms_match():
    assert _normalise_account_key("angelsbeauty.lk") == "angelsbeauty.lk"
    assert _normalise_account_key("https://www.instagram.com/angelsbeauty.lk/") == "angelsbeauty.lk"
    assert _normalise_account_key("https://instagram.com/angelsbeauty.lk?hl=en") == "angelsbeauty.lk"
    assert _normalise_account_key("@spaceylonofficial") == "spaceylonofficial"
    assert _normalise_account_key("https://www.tiktok.com/@spaceylonofficial") == "spaceylonofficial"
    assert _normalise_account_key("BeautyHarbourLK") == "beautyharbourlk"
    assert _normalise_account_key("https://www.facebook.com/BeautyHarbourLK/") == "beautyharbourlk"
    assert _normalise_account_key("https://www.youtube.com/channel/UCPQp8TxqJ2PYTgb_H-xdNvA") == "ucpqp8txqj2pytgb_h-xdnva"
    assert _normalise_account_key("https://www.youtube.com/@janetsrilanka") == "janetsrilanka"
    assert _normalise_account_key("") == ""
    assert _normalise_account_key(None) == ""


class FakeSnapshotQuery:
    def __init__(self, rows):
        self.rows = rows
        self.filters = []

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def gte(self, column, value):
        self.filters.append((column, value))
        return self

    def execute(self):
        rows = self.rows
        for column, value in self.filters:
            if column == "platform":
                rows = [row for row in rows if row.get("platform") == value]
            elif column == "analyzed_at":
                rows = [row for row in rows if str(row.get("analyzed_at") or "") >= str(value)]
        return SimpleNamespace(data=rows)


def _with_snapshots(rows):
    db = MagicMock()
    db.table.side_effect = lambda _name: FakeSnapshotQuery(rows)
    return patch("competitors.ingest_competitor.get_db", return_value=db)


def test_resume_matches_url_snapshot_to_a_bare_handle():
    rows = [{
        "platform": "instagram",
        "competitor_name": "https://www.instagram.com/angelsbeauty.lk",
        "analyzed_at": datetime.now(timezone.utc).isoformat(),
    }]
    with _with_snapshots(rows):
        assert _already_snapshotted_today("instagram", "angelsbeauty.lk") is True
        assert _already_snapshotted_today("instagram", "@angelsbeauty.lk") is True
        # a different platform is a different account
        assert _already_snapshotted_today("tiktok", "angelsbeauty.lk") is False


def test_resume_matches_tiktok_and_facebook_forms():
    now = datetime.now(timezone.utc).isoformat()
    rows = [
        {"platform": "tiktok", "competitor_name": "https://www.tiktok.com/@spaceylonofficial", "analyzed_at": now},
        {"platform": "facebook", "competitor_name": "BeautyHarbourLK", "analyzed_at": now},
    ]
    with _with_snapshots(rows):
        assert _already_snapshotted_today("tiktok", "spaceylonofficial") is True
        assert _already_snapshotted_today("tiktok", "@spaceylonofficial") is True
        assert _already_snapshotted_today("facebook", "https://www.facebook.com/BeautyHarbourLK") is True


def test_resume_uses_a_rolling_24_hour_window():
    captured = {}

    class Capturing(FakeSnapshotQuery):
        def gte(self, column, value):
            captured[column] = value
            return super().gte(column, value)

    db = MagicMock()
    db.table.return_value = Capturing([])
    with patch("competitors.ingest_competitor.get_db", return_value=db):
        _already_snapshotted_today("instagram", "angelsbeauty.lk")

    since = datetime.fromisoformat(captured["analyzed_at"])
    age_hours = (datetime.now(timezone.utc) - since).total_seconds() / 3600
    assert 23.9 < age_hours < 24.1, "the window is rolling 24 hours, not a calendar day"


def test_posts_are_saved_before_classification_and_survive_a_stall():
    calls = []
    posts = [{"post_url": "https://example.com/p/1", "platform": "tiktok", "caption": "serum"}]

    def insert(*_args, **_kwargs):
        calls.append("insert")
        return 1

    def classify(_posts):
        calls.append("classify")
        raise RuntimeError("Gemini call stalled")

    with patch("competitors.ingest_competitor._is_own_target", return_value=False), \
         patch("competitors.ingest_competitor._already_snapshotted_today", return_value=False), \
         patch("competitors.apify_client.fetch_competitor_posts", return_value=posts), \
         patch("competitors.ingest_competitor._insert_posts_with_history", side_effect=insert), \
         patch("competitors.ingest_competitor._classify_posts", side_effect=classify), \
         patch("competitors.ingest_competitor._update_post_classification") as update, \
         patch("competitors.ingest_competitor._log_run", return_value="run-1"), \
         patch("competitors.ingest_competitor._write_account_snapshot"):
        result = ingest_competitor("tiktok", "brandhandle", 20)

    assert calls == ["insert", "classify"], "the paid fetch is inserted before classification"
    assert result["added"] == 1
    assert result["error"] is None
    update.assert_not_called()


def test_classification_is_written_after_a_successful_save():
    calls = []
    posts = [{"post_url": "https://example.com/p/1", "platform": "tiktok", "caption": "serum"}]

    def classify(rows):
        calls.append("classify")
        rows[0]["content_type"] = "product"
        rows[0]["product_category"] = "skincare"

    def update(rows):
        calls.append("update")
        assert rows[0]["content_type"] == "product"

    with patch("competitors.ingest_competitor._is_own_target", return_value=False), \
         patch("competitors.ingest_competitor._already_snapshotted_today", return_value=False), \
         patch("competitors.apify_client.fetch_competitor_posts", return_value=posts), \
         patch("competitors.ingest_competitor._insert_posts_with_history", side_effect=lambda *a, **k: calls.append("insert") or 1), \
         patch("competitors.ingest_competitor._classify_posts", side_effect=classify), \
         patch("competitors.ingest_competitor._update_post_classification", side_effect=update), \
         patch("competitors.ingest_competitor._log_run", return_value="run-2"), \
         patch("competitors.ingest_competitor._write_account_snapshot"):
        ingest_competitor("tiktok", "brandhandle", 20)

    assert calls == ["insert", "classify", "update"]
