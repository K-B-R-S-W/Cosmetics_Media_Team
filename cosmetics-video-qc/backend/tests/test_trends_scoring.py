"""Scoring: outlier, share rate, dedupe, first-seen preservation, sort."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from trends.scoring import (
    dedupe,
    merge_first_seen,
    outlier,
    score_scan,
    share_rate,
    sort_items,
)

NOW = datetime(2026, 11, 30, 12, 0, tzinfo=timezone.utc)


def _row(video_id="v1", views=10000, followers=1000, shares=100, posted_days=1, is_ad=False):
    return {
        "video_id": video_id,
        "views": views,
        "creator_followers": followers,
        "shares": shares,
        "is_ad": is_ad,
        "posted_at": (NOW - timedelta(days=posted_days)).isoformat(),
        "found_by": "seed-a",
        "first_seen_at": NOW.isoformat(),
        "caption": "x",
    }


def test_outlier_is_views_over_followers():
    assert outlier(50000, 1000) == 50.0
    assert outlier(50000, 0) is None
    assert outlier(0, 1000) is None
    assert outlier(None, None) is None


def test_share_rate_is_shares_over_views():
    assert share_rate(500, 10000) == 0.05
    assert share_rate(5, 0) is None
    assert share_rate(None, 100) == 0.0


def test_dedupe_keeps_one_row_per_video_id_and_merges_seeds():
    rows = [
        {**_row("v1", views=100), "found_by": "a"},
        {**_row("v1", views=200), "found_by": "b"},
        {**_row("v2", views=50), "found_by": "a"},
    ]
    merged = dedupe(rows)
    assert len(merged) == 2
    first = next(row for row in merged if row["video_id"] == "v1")
    assert first["views"] == 200
    assert first["found_by"] == ["a", "b"]


def test_dedupe_ignores_rows_without_an_id():
    assert dedupe([{"video_id": ""}, {"video_id": "  "}]) == []


def test_first_seen_and_shortlist_state_survive_a_rescan():
    existing = {
        "video_id": "v1",
        "views": 100,
        "first_seen_at": "2026-11-01T00:00:00+00:00",
        "status": "shortlisted",
        "note": "adapt as a store skit",
        "format_tag": "store_skit",
        "video_status": "saved",
        "video_key": "trends/videos/v1.mp4",
        "shortlisted_at": "2026-11-02T00:00:00+00:00",
        "last_played_at": "2026-11-03T00:00:00+00:00",
        "expires_at": "2026-12-02T00:00:00+00:00",
        "found_by": ["a"],
    }
    incoming = {
        "video_id": "v1",
        "views": 999,
        "first_seen_at": "2026-11-30T00:00:00+00:00",
        "status": "new",
        "found_by": "b",
        "caption": "new caption",
    }
    merged = merge_first_seen(existing, incoming)
    assert merged["views"] == 999
    assert merged["caption"] == "new caption"
    assert merged["first_seen_at"] == "2026-11-01T00:00:00+00:00"
    assert merged["status"] == "shortlisted"
    assert merged["note"] == "adapt as a store skit"
    assert merged["video_status"] == "saved"
    assert merged["expires_at"] == "2026-12-02T00:00:00+00:00"
    assert merged["found_by"] == ["a", "b"]


def test_score_scan_filters_before_dedupe():
    rows = [
        _row("v1", views=50000),
        _row("v1", views=50000),           # duplicate of the kept row
        _row("v2", views=100),             # below the view floor
        _row("v3", views=50000, is_ad=True),  # an ad
        _row("v4", views=50000, posted_days=30),  # too old
    ]
    result = score_scan(rows, now=NOW, window_days=14, min_views=5000)
    assert result["found"] == 5
    assert result["kept"] == 1
    assert result["excluded"] == 3
    assert result["excluded_by_reason"] == {"views": 1, "ad": 1, "too_old": 1}
    assert result["items"][0]["video_id"] == "v1"
    assert result["items"][0]["outlier"] == 50.0


def test_sort_is_descending_and_deterministic():
    rows = [
        {"video_id": "a", "outlier": 2, "views": 10, "share_rate": 0.1},
        {"video_id": "b", "outlier": 5, "views": 10, "share_rate": 0.5},
        {"video_id": "c", "outlier": 5, "views": 99, "share_rate": 0.2},
    ]
    assert [row["video_id"] for row in sort_items(rows, "outlier")] == ["c", "b", "a"]
    assert [row["video_id"] for row in sort_items(rows, "share_rate")] == ["b", "c", "a"]
    # An unknown sort key falls back to outlier rather than returning nothing.
    assert [row["video_id"] for row in sort_items(rows, "nonsense")] == ["c", "b", "a"]
