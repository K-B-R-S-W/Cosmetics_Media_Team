"""YouTube trends: normalise, quota guard, scan and worker dispatch. No network."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from tests.test_trends_worker import FakeDb
from trends.apify_scan import ScanPlan
from trends.normalise import normalise_youtube_item, youtube_duration_sec
from trends.worker import TrendsError, run_scan_job
from trends.youtube_scan import (
    YoutubeKeyMissing,
    estimated_quota,
    regions_for,
    run_youtube_scan,
)

NOW = datetime(2026, 12, 14, 12, 0, tzinfo=timezone.utc)
SECRET = "AIza-recognizable-fake-secret"


def _resource(video_id="abc123", views=80_000, duration="PT45S", channel="UC1", **snippet):
    return {
        "id": video_id,
        "snippet": {
            "title": "Skincare skit at the counter",
            "channelId": channel,
            "channelTitle": "Counter Girl",
            "publishedAt": (NOW - timedelta(days=2)).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "thumbnails": {"high": {"url": "https://i.ytimg.com/vi/x/hq.jpg"}},
            "tags": ["skincare", "skit"],
            "liveBroadcastContent": "none",
            **snippet,
        },
        "statistics": {"viewCount": str(views), "likeCount": "900", "commentCount": "12"},
        "contentDetails": {"duration": duration},
    }


class FakeYoutube:
    """Records every call; answers search, videos and channels like the real API."""

    def __init__(self, status=200, error_reason=None):
        self.calls = []
        self.status = status
        self.error_reason = error_reason

    def __call__(self, url, params):
        self.calls.append((url, dict(params)))
        if self.status != 200:
            return self.status, {"error": {"errors": [{"reason": self.error_reason}]}}
        if url.endswith("/search"):
            return 200, {"items": [{"id": {"videoId": "abc123"}}, {"id": {"videoId": "long1"}}]}
        if url.endswith("/channels"):
            return 200, {"items": [{"id": "UC1", "statistics": {"subscriberCount": "2000"}}]}
        if params.get("chart") == "mostPopular":
            return 200, {"items": [_resource("chart1")]}
        return 200, {"items": [_resource("abc123"), _resource("long1", duration="PT10M")]}


def _plan(seeds):
    return ScanPlan(seeds=[s["term"] for s in seeds], results_per_seed=10, results_cap=120,
                    spend_cap_usd=1.0, cost_per_result_usd=0.0)


def test_duration_parser():
    assert youtube_duration_sec("PT45S") == 45.0
    assert youtube_duration_sec("PT1M5S") == 65.0
    assert youtube_duration_sec("PT1H") == 3600.0
    assert youtube_duration_sec("P0D") is None
    assert youtube_duration_sec(None) is None


def test_normalise_keeps_a_short_and_namespaces_the_id():
    row = normalise_youtube_item({**_resource(), "channelSubscribers": 2000},
                                 found_by="skincare skit", now=NOW)
    assert row["video_id"] == "youtube:abc123"
    assert row["link"] == "https://www.youtube.com/shorts/abc123"
    assert row["views"] == 80_000
    assert row["creator_followers"] == 2000
    assert row["shares"] == 0
    assert "#skincare" in row["caption"]
    assert row["cover_url"].startswith("https://i.ytimg.com")
    assert row["found_by"] == ["skincare skit"]


@pytest.mark.parametrize("item", [
    _resource(duration="PT10M"),
    _resource(duration="garbage"),
    _resource(liveBroadcastContent="live"),
    {"snippet": {}},
])
def test_normalise_rejects_non_shorts_and_unreadable(item):
    assert normalise_youtube_item(item, found_by="x", now=NOW) is None


def test_regions():
    assert regions_for({"region": "lk", "kind": "youtube_search"}) == ["LK"]
    assert regions_for({"region": "global", "kind": "youtube_search"}) == [None]
    assert regions_for({"region": "global", "kind": "youtube_chart"}) == ["US"]
    assert regions_for({"region": "both", "kind": "youtube_chart"}) == ["LK", "US"]


def test_estimated_quota_counts_searches_far_above_charts():
    search = {"kind": "youtube_search", "region": "global"}
    chart = {"kind": "youtube_chart", "region": "global"}
    assert estimated_quota([search]) > estimated_quota([chart])


def test_scan_collects_filters_and_reports_quota_without_leaking_the_key():
    seeds = [
        {"term": "skincare skit", "kind": "youtube_search", "region": "global"},
        {"term": "26", "kind": "youtube_chart", "region": "lk"},
    ]
    api = FakeYoutube()
    result = run_youtube_scan(_plan(seeds), seeds, getter=api, key=SECRET, now=NOW)
    ids = {item["id"] for item in result["items"]}
    assert ids == {"abc123", "long1", "chart1"}  # the long one is dropped by the normaliser
    assert result["run_meta"]["cost_usd"] == 0.0
    assert result["run_meta"]["quota_units"] == 100 + 1 + 1 + 1  # search, videos, chart, channels
    subs = {item["id"]: item["channelSubscribers"] for item in result["items"]}
    assert subs["abc123"] == 2000
    search_call = next(c for c in api.calls if c[0].endswith("/search"))
    assert search_call[1]["videoDuration"] == "short"
    assert search_call[1]["order"] == "viewCount"
    assert "regionCode" not in search_call[1]
    chart_call = next(c for c in api.calls if c[1].get("chart") == "mostPopular")
    assert chart_call[1]["regionCode"] == "LK"
    assert SECRET not in str(result)


def test_quota_exhausted_stops_cleanly_with_a_note():
    seeds = [{"term": "skincare skit", "kind": "youtube_search", "region": "global"}]
    result = run_youtube_scan(_plan(seeds), seeds, getter=FakeYoutube(403, "quotaExceeded"),
                              key=SECRET, now=NOW)
    assert result["items"] == []
    assert "quota" in result["run_meta"]["note"].lower()
    assert SECRET not in result["run_meta"]["note"]


def test_missing_key_is_a_clear_error():
    seeds = [{"term": "x", "kind": "youtube_search"}]
    with pytest.raises(YoutubeKeyMissing):
        run_youtube_scan(_plan(seeds), seeds, getter=FakeYoutube(), key="  ", now=NOW)


def test_worker_runs_a_youtube_scan_end_to_end():
    db = FakeDb()
    db.tables["trend_seeds"] += [
        {"id": 1, "term": "skincare skit", "kind": "youtube_search", "is_active": True,
         "platform": "youtube", "category": "skincare-skits", "region": "global"},
        {"id": 2, "term": "beauty advisor skit", "kind": "search", "is_active": True},
    ]
    db.tables["trend_categories"] = [
        {"slug": "skincare-skits", "include_keywords": ["skincare", "skit"],
         "exclude_keywords": [], "is_active": True, "sort_order": 1}
    ]
    result = run_scan_job(
        db, platform="youtube", youtube_getter=FakeYoutube(),
        cover_store=lambda video_id, url: None, now=NOW,
    )
    assert result["saved"] == 1  # only the 45 s short; TikTok seeds were not used
    item = db.tables["trend_items"][0]
    assert item["video_id"] == "youtube:abc123"
    assert item["platform"] == "youtube"
    assert item["category"] == "skincare-skits"
    assert item["relevance_score"] == 1.0
    assert item["trend_score"] > 0
    assert item["velocity_views"] is None  # first sight: never invented
    run = db.tables["trend_runs"][0]
    assert run["status"] == "succeeded"
    assert float(run["estimated_cost_usd"]) == 0.0


def test_youtube_without_a_key_fails_the_run_with_a_plain_message(monkeypatch):
    monkeypatch.setattr("trends.youtube_scan._api_key", lambda: "")
    db = FakeDb()
    db.tables["trend_seeds"].append(
        {"id": 1, "term": "skincare skit", "kind": "youtube_search", "is_active": True}
    )
    with pytest.raises(TrendsError) as caught:
        run_scan_job(db, platform="youtube", now=NOW)
    assert "YOUTUBE_API_KEY" in str(caught.value)
    assert db.tables["trend_runs"][0]["status"] == "failed"


def test_runner_platform_falls_back_to_tiktok():
    from worker.runner import _trends_scan_platform

    assert _trends_scan_platform("youtube") == "youtube"
    assert _trends_scan_platform(" YouTube ") == "youtube"
    assert _trends_scan_platform(None) == "tiktok"
    assert _trends_scan_platform("instagram") == "instagram"
    assert _trends_scan_platform("facebook") == "facebook"
    assert _trends_scan_platform("snapchat") == "tiktok"  # not a Trends platform
    assert _trends_scan_platform("nonsense") == "tiktok"


def test_namespaced_video_is_never_downloaded():
    from trends.worker import save_video_job

    def boom(*args, **kwargs):  # pragma: no cover - must not be called
        raise AssertionError("a YouTube reel must not be downloaded")

    result = save_video_job(FakeDb(), video_id="youtube:abc123",
                            video_url="https://www.youtube.com/shorts/abc123",
                            video_caller=boom)
    assert result["ok"] is True and result["skipped"] == "embed"
