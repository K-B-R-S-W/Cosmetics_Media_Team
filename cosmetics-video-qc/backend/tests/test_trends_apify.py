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


# --------------------------------------------------------------------------- #
# Token scoping: the Apify bearer must only ever go to https://api.apify.com.  #
# --------------------------------------------------------------------------- #
class _Recorder:
    """Records the URL and headers of every hop a client would request."""

    def __init__(self, redirect_to=None):
        self.calls = []
        self.redirect_to = redirect_to

    def client(self):
        recorder = self

        class FakeResponse:
            def __init__(self, status, headers, url, content=b""):
                self.status_code = status
                self.headers = headers
                self.url = url
                self.content = content
                self.is_redirect = status in (301, 302, 303, 307, 308)

        class FakeHttpClient:
            def __init__(self, *args, **kwargs):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def get(self, url, headers=None):
                recorder.calls.append({"url": str(url), "headers": dict(headers or {})})
                if recorder.redirect_to and len(recorder.calls) == 1:
                    return FakeResponse(
                        302,
                        {"location": recorder.redirect_to},
                        httpx_url(str(url)),
                    )
                return FakeResponse(200, {"content-type": "video/mp4"}, httpx_url(str(url)), b"data")

        return FakeHttpClient


def httpx_url(value):
    import httpx

    return httpx.URL(value)


def _patch_httpx(monkeypatch, recorder):
    import httpx

    monkeypatch.setattr(httpx, "Client", lambda *a, **k: recorder.client())


def _patch_tokens(monkeypatch):
    import competitors.apify_client as apify

    monkeypatch.setattr(apify, "_get_tokens", lambda workload: ("trends-token-value", ""))


def test_lookalike_hosts_never_receive_the_authorization_header(monkeypatch):
    import trends.video_save as module

    _patch_tokens(monkeypatch)
    for url in (
        "https://evil.example/?x=api.apify.com",
        "https://api.apify.com.evil.example/v2/key-value-stores/x/records/y",
        "http://api.apify.com/v2/key-value-stores/x/records/y",
        "https://api.apify.com@evil.example/v2/x",
        "https://evil.example/api.apify.com/v2/x",
        "ftp://api.apify.com/v2/x",
    ):
        recorder = _Recorder()
        _patch_httpx(monkeypatch, recorder)
        module._fetch_media(url)
        assert recorder.calls, url
        assert all("Authorization" not in call["headers"] for call in recorder.calls), url


def test_the_real_host_does_receive_the_header(monkeypatch):
    import trends.video_save as module

    _patch_tokens(monkeypatch)
    recorder = _Recorder()
    _patch_httpx(monkeypatch, recorder)
    module._fetch_media("https://api.apify.com/v2/key-value-stores/x/records/y")
    assert recorder.calls[0]["headers"].get("Authorization") == "Bearer trends-token-value"


def test_a_redirect_away_from_apify_drops_the_header(monkeypatch):
    import trends.video_save as module

    _patch_tokens(monkeypatch)
    recorder = _Recorder(redirect_to="https://cdn.example/video.mp4")
    _patch_httpx(monkeypatch, recorder)
    module._fetch_media("https://api.apify.com/v2/key-value-stores/x/records/y")
    assert len(recorder.calls) == 2
    assert "Authorization" in recorder.calls[0]["headers"]
    assert "Authorization" not in recorder.calls[1]["headers"]


def test_a_redirect_that_reintroduces_apify_gets_the_header_again(monkeypatch):
    import trends.video_save as module

    _patch_tokens(monkeypatch)
    recorder = _Recorder(redirect_to="https://api.apify.com/v2/other/record")
    _patch_httpx(monkeypatch, recorder)
    module._fetch_media("https://api.apify.com/v2/key-value-stores/x/records/y")
    assert "Authorization" in recorder.calls[1]["headers"]


def test_the_authorization_header_is_never_logged(monkeypatch, caplog):
    import logging as logging_module

    import trends.video_save as module

    _patch_tokens(monkeypatch)
    recorder = _Recorder()
    _patch_httpx(monkeypatch, recorder)
    with caplog.at_level(logging_module.DEBUG):
        module._fetch_media("https://api.apify.com/v2/key-value-stores/x/records/y")
        module._fetch_media("https://evil.example/?x=api.apify.com")
    assert "trends-token-value" not in caplog.text


def test_fetch_fails_without_a_token_for_apify(monkeypatch):
    import competitors.apify_client as apify
    import trends.video_save as module

    monkeypatch.setattr(apify, "_get_tokens", lambda workload: ("", ""))
    recorder = _Recorder()
    _patch_httpx(monkeypatch, recorder)
    assert module._fetch_media("https://api.apify.com/v2/x") is None


class _FakeHttpResponse:
    def __init__(self, status, headers, url, content=b""):
        self.status_code = status
        self.headers = headers
        self.url = url
        self.content = content
        self.is_redirect = status in (301, 302, 303, 307, 308)


class _FakeHttpxClient:
    """Records each hop; optionally answers the first GET with a 302."""

    redirect_to = None
    calls = []

    def __init__(self, *args, **kwargs):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def get(self, url, headers=None):
        import httpx

        type(self).calls.append({"url": str(url), "headers": dict(headers or {})})
        if type(self).redirect_to and len(type(self).calls) == 1:
            return _FakeHttpResponse(
                302, {"location": type(self).redirect_to}, httpx.URL(str(url))
            )
        return _FakeHttpResponse(200, {"content-type": "video/mp4"}, httpx.URL(str(url)), b"data")


def _run_fetch(monkeypatch, url, redirect_to=None):
    import httpx

    import trends.video_save as module

    class Client(_FakeHttpxClient):
        calls = []

    Client.redirect_to = redirect_to
    monkeypatch.setattr(httpx, "Client", Client)
    module._fetch_media(url)
    return Client.calls


def _patch_tokens(monkeypatch, token="trends-token-value"):
    import competitors.apify_client as apify

    monkeypatch.setattr(apify, "_get_tokens", lambda workload: (token, ""))


def test_lookalike_hosts_never_receive_the_authorization_header(monkeypatch):
    _patch_tokens(monkeypatch)
    for url in (
        "https://evil.example/?x=api.apify.com",
        "https://api.apify.com.evil.example/v2/key-value-stores/x/records/y",
        "http://api.apify.com/v2/key-value-stores/x/records/y",
        "https://api.apify.com@evil.example/v2/x",
        "https://evil.example/api.apify.com/v2/x",
        "ftp://api.apify.com/v2/x",
    ):
        calls = _run_fetch(monkeypatch, url)
        assert calls, url
        assert all("Authorization" not in call["headers"] for call in calls), url


def test_the_real_host_does_receive_the_header(monkeypatch):
    _patch_tokens(monkeypatch)
    calls = _run_fetch(monkeypatch, "https://api.apify.com/v2/key-value-stores/x/records/y")
    assert calls[0]["headers"].get("Authorization") == "Bearer trends-token-value"


def test_a_redirect_away_from_apify_drops_the_header(monkeypatch):
    _patch_tokens(monkeypatch)
    calls = _run_fetch(
        monkeypatch,
        "https://api.apify.com/v2/key-value-stores/x/records/y",
        redirect_to="https://cdn.example/video.mp4",
    )
    assert len(calls) == 2
    assert "Authorization" in calls[0]["headers"]
    assert "Authorization" not in calls[1]["headers"]


def test_a_redirect_that_reintroduces_apify_gets_the_header_again(monkeypatch):
    _patch_tokens(monkeypatch)
    calls = _run_fetch(
        monkeypatch,
        "https://api.apify.com/v2/key-value-stores/x/records/y",
        redirect_to="https://api.apify.com/v2/other/record",
    )
    assert "Authorization" in calls[1]["headers"]


def test_the_authorization_header_is_never_logged(monkeypatch, caplog):
    import logging as logging_module

    _patch_tokens(monkeypatch)
    with caplog.at_level(logging_module.DEBUG):
        _run_fetch(monkeypatch, "https://api.apify.com/v2/key-value-stores/x/records/y")
        _run_fetch(monkeypatch, "https://evil.example/?x=api.apify.com")
    assert "trends-token-value" not in caplog.text


def test_fetch_fails_without_a_token_for_apify(monkeypatch):
    _patch_tokens(monkeypatch, token="")
    calls = _run_fetch(monkeypatch, "https://api.apify.com/v2/x")
    assert calls == []
