"""Guard rails: the input shape, the token pool, and the worker dispatch.

These are the tests that stop a paid run from being misconfigured and stop a new
run type from silently reaching the competitor ingest.
"""

from __future__ import annotations

import inspect

from trends import apify_scan, video_save
from trends.constants import ACTOR_ID, WORKLOAD


def test_scan_input_matches_the_documented_actor_fields():
    payload = apify_scan.build_input(["beauty advisor skit"], results_per_seed=15)
    assert payload == {
        "searchQueries": ["beauty advisor skit"],
        "searchSection": "/video",
        "videoSearchSorting": "MOST_LIKED",
        "videoSearchDateFilter": "PAST_MONTH",
        "resultsPerPage": 15,
        "shouldDownloadVideos": False,
        "shouldDownloadCovers": False,
        "downloadSubtitlesOptions": "NEVER_DOWNLOAD_SUBTITLES",
        "proxyCountryCode": "None",
    }


def test_video_input_enables_download_for_one_url():
    payload = video_save.build_input("https://www.tiktok.com/@a/video/1")
    assert payload["postURLs"] == ["https://www.tiktok.com/@a/video/1"]
    assert payload["shouldDownloadVideos"] is True
    assert payload["resultsPerPage"] == 1
    # The scan budget is never spent on a download run.
    assert "searchQueries" not in payload


def test_plan_caps_results_and_estimates_from_the_env_default():
    plan = apify_scan.build_plan(
        ["a", "b", "c", "d", "e", "f", "g", "h"],
        results_per_seed=15,
        results_cap=16,
        spend_cap_usd=0.30,
        cost_per_result_usd=0.006,
    )
    assert plan.requested_results <= 16
    assert plan.estimated_cost_usd <= 0.30
    assert plan.within_budget() is True


def test_plan_reduces_the_per_seed_count_when_the_cap_is_tight():
    plan = apify_scan.build_plan(
        ["a", "b", "c", "d"],
        results_per_seed=50,
        results_cap=20,
        spend_cap_usd=1.0,
        cost_per_result_usd=0.006,
    )
    assert plan.results_per_seed == 5
    assert plan.requested_results == 20


def test_scan_and_video_use_the_trends_workload_and_actor():
    assert WORKLOAD == "trends"
    assert ACTOR_ID == "clockworks/tiktok-scraper"
    # Both modules pass WORKLOAD (never a platform name) to the failover helper,
    # which is what keeps the trends token slots isolated.
    scan_src = inspect.getsource(apify_scan.run_scan)
    video_src = inspect.getsource(video_save.download_video)
    assert "_call_actor_with_failover(WORKLOAD" in scan_src
    assert "_call_actor_with_failover(WORKLOAD" in video_src
    assert '"tiktok", ' not in scan_src
    assert '"tiktok", ' not in video_src


def test_token_pool_resolves_only_the_trends_names(monkeypatch):
    """`_get_tokens("trends")` must ask for TRENDS slots and never another platform."""
    import competitors.apify_client as apify

    asked: list[list[str]] = []

    def fake_resolve(names, force=False):
        asked.append(list(names))
        return {name: (f"value-{name}" if name.endswith("_1") else "") for name in names}

    monkeypatch.setattr(apify, "resolve_provider_values", fake_resolve)
    slot1, slot2 = apify._get_tokens("trends")

    assert slot1 == "value-APIFY_API_TOKEN_TRENDS_1"
    assert slot2 == ""
    requested = asked[0]
    assert "APIFY_API_TOKEN_TRENDS_1" in requested
    assert "APIFY_API_TOKEN_TRENDS_2" in requested
    # No other workload's token can be reached through the trends lookup.
    for name in requested:
        assert "INSTAGRAM" not in name
        assert "TIKTOK" not in name
        assert "YOUTUBE" not in name
        assert "META" not in name
        assert "RESERVE" not in name


def test_media_urls_is_used_when_the_actor_stores_the_file_in_its_kv_store():
    """With shouldDownloadVideos the file lives in a Key-Value store and the item
    carries an api.apify.com URL in mediaUrls, not downloadAddr/playAddr."""
    item = {
        "id": "7709976864101633313",
        "mediaUrls": ["https://api.apify.com/v2/key-value-stores/S/records/video-x.mp4"],
        "webVideoUrl": "https://www.tiktok.com/@a/video/7709976864101633313",
    }
    captured = {}

    def fake_caller(payload, meta):
        meta["cost_usd"] = 0.006
        return [item]

    def fake_store(data, key, content_type):
        captured["key"] = key
        captured["bytes"] = len(data)
        return key

    # Patch the media fetch so no network is touched.
    import trends.video_save as module

    original = module._fetch_media
    module._fetch_media = lambda url: (b"x" * 1024, "video/mp4")
    try:
        result = module.download_video(
            "https://www.tiktok.com/@a/video/1",
            caller=fake_caller,
            store_bytes=fake_store,
            video_id="7709976864101633313",
        )
    finally:
        module._fetch_media = original
    assert result["ok"] is True
    assert captured["key"] == "trends/videos/7709976864101633313.mp4"
    assert captured["bytes"] == 1024


def test_oversize_video_is_rejected_before_storage():
    import trends.video_save as module

    original = module._fetch_media
    module._fetch_media = lambda url: (b"x" * (module.MAX_VIDEO_BYTES + 1), "video/mp4")
    try:
        result = module.download_video(
            "https://www.tiktok.com/@a/video/1",
            caller=lambda payload, meta: [{"id": "1", "mediaUrls": ["https://api.apify.com/x"]}],
            store_bytes=lambda data, key, ct: key,
            video_id="1",
        )
    finally:
        module._fetch_media = original
    assert result == {"ok": False, "reason": "too_large", "cost_usd": None}


def test_non_video_content_type_is_rejected():
    import trends.video_save as module

    original = module._fetch_media
    module._fetch_media = lambda url: (b"<html>", "text/html")
    try:
        result = module.download_video(
            "https://www.tiktok.com/@a/video/1",
            caller=lambda payload, meta: [{"id": "1", "mediaUrls": ["https://api.apify.com/x"]}],
            store_bytes=lambda data, key, ct: key,
            video_id="1",
        )
    finally:
        module._fetch_media = original
    assert result["ok"] is False
    assert result["reason"] == "not_video"
