from __future__ import annotations

from datetime import datetime, timezone
from unittest.mock import patch

from competitors.apify_client import _call_actor_with_failover
from scrapers.single_post import fetch_checkpoint_post_metrics

FIXED_NOW = datetime(2026, 12, 2, 1, 0, 0, tzinfo=timezone.utc)


def _fixed_clock():
    return FIXED_NOW


def test_apify_failover_populates_started_and_finished_iso_in_run_meta():
    started_dt = datetime(2026, 12, 2, 0, 58, 0, tzinfo=timezone.utc)
    finished_dt = datetime(2026, 12, 2, 0, 59, 30, tzinfo=timezone.utc)

    class _FakeDataset:
        def iterate_items(self):
            return [{"id": "123", "stats": {"playCount": 42}}]

    class _FakeActor:
        def call(self, **_kwargs):
            return {
                "id": "run-abc",
                "defaultDatasetId": "ds-1",
                "usageTotalUsd": 0.012,
                "startedAt": started_dt,
                "finishedAt": finished_dt,
            }

    class _FakeRunClient:
        def get(self):
            return {
                "id": "run-abc",
                "usageTotalUsd": 0.012,
                "startedAt": started_dt,
                "finishedAt": finished_dt,
            }

    class _FakeClient:
        def actor(self, _actor_id):
            return _FakeActor()

        def run(self, _run_id):
            return _FakeRunClient()

        def dataset(self, _ds_id):
            return _FakeDataset()

    meta: dict = {}
    with (
        patch("competitors.apify_client._get_tokens", return_value=("tok-1", None)),
        patch("competitors.apify_client._get_client_for_token", return_value=_FakeClient()),
    ):
        items = _call_actor_with_failover("tiktok", "actor-x", {"postURLs": ["u"]}, run_meta=meta)

    assert len(items) == 1
    assert meta["run_id"] == "run-abc"
    assert meta["cost_usd"] == 0.012
    assert meta["started_at"] == "2026-12-02T00:58:00Z"
    assert meta["finished_at"] == "2026-12-02T00:59:30Z"
    assert isinstance(meta["started_at"], str)
    assert isinstance(meta["finished_at"], str)


def test_apify_failover_resets_detail_between_slot_attempts():
    class _RateLimitErr(RuntimeError):
        status_code = 429

    class _Slot1Dataset:
        def iterate_items(self):
            raise _RateLimitErr("rate limit on dataset")

    class _Slot2Dataset:
        def iterate_items(self):
            return [{"id": "123", "stats": {"playCount": 10}}]

    class _Slot1Client:
        def actor(self, _actor_id):
            return type("A", (), {"call": lambda self, **_kw: {"id": "run-1", "defaultDatasetId": "ds-1"}})()

        def run(self, _run_id):
            return type(
                "R",
                (),
                {
                    "get": lambda self: {
                        "id": "run-1",
                        "startedAt": "2026-12-02T00:00:00Z",
                        "finishedAt": "2026-12-02T00:01:00Z",
                    }
                },
            )()

        def dataset(self, _ds_id):
            return _Slot1Dataset()

    class _Slot2Client:
        def actor(self, _actor_id):
            return type("A", (), {"call": lambda self, **_kw: {"id": None, "defaultDatasetId": "ds-2"}})()

        def dataset(self, _ds_id):
            return _Slot2Dataset()

    clients = {"tok-1": _Slot1Client(), "tok-2": _Slot2Client()}
    meta: dict = {}
    with (
        patch("competitors.apify_client._get_tokens", return_value=("tok-1", "tok-2")),
        patch("competitors.apify_client._get_client_for_token", side_effect=lambda t: clients[t]),
    ):
        items = _call_actor_with_failover("tiktok", "actor-x", {"postURLs": ["u"]}, run_meta=meta)

    assert len(items) == 1
    assert meta["slot"] == "Slot 2"
    assert meta["started_at"] is None
    assert meta["finished_at"] is None


def test_invalid_url_host_and_unsupported_platforms_never_call_actor():
    with patch("competitors.apify_client._call_actor_with_failover") as mock_call:
        bad_host = fetch_checkpoint_post_metrics("tiktok", "https://www.instagram.com/reel/ABC123/", now_fn=_fixed_clock)
        assert bad_host["ok"] is False
        assert bad_host["error_code"] == "invalid_url"
        assert bad_host["retryable"] is False
        assert bad_host["metrics"] is None

        bad_scheme = fetch_checkpoint_post_metrics("instagram", "ftp://instagram.com/p/ABC123/", now_fn=_fixed_clock)
        assert bad_scheme["ok"] is False
        assert bad_scheme["error_code"] == "invalid_url"
        assert bad_scheme["retryable"] is False

        unknown_plat = fetch_checkpoint_post_metrics("snapchat", "https://www.instagram.com/p/ABC123/", now_fn=_fixed_clock)
        assert unknown_plat["ok"] is False
        assert unknown_plat["error_code"] == "unsupported_platform"
        assert unknown_plat["retryable"] is False

        fb_bad_host = fetch_checkpoint_post_metrics("facebook", "https://www.tiktok.com/@a/video/1", now_fn=_fixed_clock)
        assert fb_bad_host["error_code"] == "invalid_url"

        yt_bad_host = fetch_checkpoint_post_metrics("youtube", "https://www.facebook.com/reel/12345", now_fn=_fixed_clock)
        assert yt_bad_host["error_code"] == "invalid_url"

        mock_call.assert_not_called()


# ---- Facebook: the watchlist-refresh actor, matched by post id --------------------------------

FB_URL = "https://www.facebook.com/reel/1387225273343842/"


def _fb_row(**over):
    row = {
        "contentId": "1387225273343842",
        "inputUrl": FB_URL,
        "status": "ok",
        "plays": 21383,
        "views": 900,
        "likes": 79,
        "comments": 1,
        "shares": 0,
        "contentMetricStatus": [],
    }
    row.update(over)
    return row


def _run_facebook(items, url=FB_URL, error=None):
    def _fake(workload, actor_id, run_input, run_meta=None):
        assert workload == "facebook"
        assert run_input["startUrls"] == [url]
        if run_meta is not None:
            run_meta.update({"run_id": "run-fb", "cost_usd": 0.004, "finished_at": "2026-12-02T01:00:00Z"})
        if error:
            raise error
        return items

    with patch("competitors.apify_client._call_actor_with_failover", side_effect=_fake):
        return fetch_checkpoint_post_metrics("facebook", url, now_fn=_fixed_clock)


def test_facebook_reads_plays_not_the_smaller_views_counter():
    out = _run_facebook([_fb_row()])
    assert out["ok"] is True
    assert out["metrics"] == {
        "actual_views": 21383,
        "actual_likes": 79,
        "actual_comments": 1,
        "actual_shares": 0,
        "actual_saves": None,
    }
    assert out["apify_run_id"] == "run-fb" and out["cost_usd"] == 0.004


def test_facebook_url_echo_never_overrides_a_different_post_id():
    # The link names reel 1387...; the echoed row is another post: refused, not recorded.
    out = _run_facebook([_fb_row(contentId="999", inputUrl=FB_URL)])
    assert out["ok"] is False and out["error_code"] == "post_mismatch" and out["metrics"] is None


def test_facebook_shares_are_unknown_when_the_actor_only_displays_them():
    shares_displayed = [{"metric": "shares", "status": "missing", "precision": "exact"}]
    out = _run_facebook([_fb_row(shares=0, contentMetricStatus=shares_displayed)])
    assert out["ok"] is True and out["metrics"]["actual_shares"] is None
    exact = _run_facebook([_fb_row(shares=7, contentMetricStatus=[{"metric": "shares", "status": "present", "precision": "exact"}])])
    assert exact["metrics"]["actual_shares"] == 7


def test_facebook_other_post_in_the_dataset_is_a_mismatch_never_used():
    out = _run_facebook([_fb_row(contentId="999", inputUrl="https://www.facebook.com/reel/999/")])
    assert out["ok"] is False and out["error_code"] == "post_mismatch" and out["retryable"] is True
    assert out["metrics"] is None


def test_facebook_short_link_matches_only_by_the_exact_url_echo():
    short = "https://fb.watch/abc123/"
    echoed = _run_facebook([_fb_row(contentId="42", inputUrl=short)], url=short)
    assert echoed["ok"] is True and echoed["metrics"]["actual_views"] == 21383
    guessed = _run_facebook([_fb_row(contentId="42", inputUrl="https://fb.watch/other/")], url=short)
    assert guessed["ok"] is False and guessed["error_code"] == "post_mismatch"


def test_facebook_without_public_metrics_or_plays_is_unavailable_not_zero():
    no_metrics = _run_facebook([_fb_row(status="resolved_no_public_metrics")])
    assert no_metrics["ok"] is False and no_metrics["error_code"] == "metric_unavailable"
    no_plays = _run_facebook([_fb_row(plays=None)])
    assert no_plays["ok"] is False and no_plays["error_code"] == "metric_unavailable"
    zero = _run_facebook([_fb_row(plays=0)])
    assert zero["ok"] is True and zero["metrics"]["actual_views"] == 0


def test_facebook_empty_dataset_provider_error_and_actor_failure_are_retryable():
    assert _run_facebook([])["error_code"] == "empty_dataset"
    err = _run_facebook([_fb_row(error="blocked")])
    assert err["ok"] is False and err["error_code"] == "provider_error" and err["retryable"] is True
    boom = _run_facebook([], error=RuntimeError("apify down"))
    assert boom["ok"] is False and boom["error_code"] == "scraper_error" and boom["retryable"] is True


# ---- YouTube: the official Data API (no Apify run) ----------------------------------------------

YT_ID = "dQw4w9WgXcQ"


class _FakeYouTube:
    def __init__(self, response=None, error=None):
        self.response, self.error, self.calls = response, error, []

    def videos(self):
        return self

    def list(self, **kwargs):
        self.calls.append(kwargs)
        return self

    def execute(self):
        if self.error:
            raise self.error
        return self.response


def _run_youtube(url, response=None, error=None):
    fake = _FakeYouTube(response, error)
    with patch("scrapers.youtube.api._build_service", return_value=fake):
        return fetch_checkpoint_post_metrics("youtube", url, now_fn=_fixed_clock), fake


def test_youtube_reads_statistics_for_shorts_watch_and_short_links():
    resp = {"items": [{"id": YT_ID, "statistics": {"viewCount": "1358", "likeCount": "15", "commentCount": "2"}}]}
    for url in (
        f"https://www.youtube.com/shorts/{YT_ID}",
        f"https://www.youtube.com/watch?v={YT_ID}&t=5s",
        f"https://youtu.be/{YT_ID}?si=abc",
        f"https://m.youtube.com/live/{YT_ID}",
    ):
        out, fake = _run_youtube(url, resp)
        assert out["ok"] is True, url
        assert out["metrics"] == {
            "actual_views": 1358,
            "actual_likes": 15,
            "actual_comments": 2,
            "actual_shares": None,
            "actual_saves": None,
        }
        assert out["cost_usd"] == 0.0 and out["apify_run_id"] is None
        assert fake.calls == [{"part": "statistics", "id": YT_ID}]


def test_youtube_hidden_likes_stay_unknown_and_missing_view_count_is_unavailable():
    hidden = {"items": [{"id": YT_ID, "statistics": {"viewCount": "7"}}]}
    out, _ = _run_youtube(f"https://youtu.be/{YT_ID}", hidden)
    assert out["ok"] is True and out["metrics"]["actual_likes"] is None and out["metrics"]["actual_comments"] is None
    none, _ = _run_youtube(f"https://youtu.be/{YT_ID}", {"items": [{"id": YT_ID, "statistics": {}}]})
    assert none["ok"] is False and none["error_code"] == "metric_unavailable"


def test_youtube_unknown_video_and_wrong_item_are_not_used():
    out, _ = _run_youtube(f"https://youtu.be/{YT_ID}", {"items": []})
    assert out["ok"] is False and out["error_code"] == "empty_dataset" and out["retryable"] is True
    other, _ = _run_youtube(f"https://youtu.be/{YT_ID}", {"items": [{"id": "AAAAAAAAAAA", "statistics": {"viewCount": "9"}}]})
    assert other["ok"] is False and other["error_code"] == "empty_dataset"


def test_youtube_invalid_video_id_never_calls_the_api():
    with patch("scrapers.youtube.api._build_service") as build:
        for url in ("https://www.youtube.com/watch?v=short", "https://www.youtube.com/", "https://youtu.be/"):
            out = fetch_checkpoint_post_metrics("youtube", url, now_fn=_fixed_clock)
            assert out["ok"] is False and out["error_code"] == "invalid_url" and out["retryable"] is False
        build.assert_not_called()


def test_youtube_api_error_never_leaks_the_api_key():
    secret = "AIza" + "B" * 35
    err = RuntimeError(
        f'<HttpError 403 when requesting https://www.googleapis.com/youtube/v3/videos?part=statistics&id={YT_ID}&key={secret} '
        f'returned "quota exceeded">'
    )
    out, _ = _run_youtube(f"https://youtu.be/{YT_ID}", error=err)
    assert out["ok"] is False and out["error_code"] == "scraper_error" and out["retryable"] is True
    assert secret not in out["error_message"] and "key=[REDACTED]" in out["error_message"]
    missing_key = RuntimeError("bare AIza" + "C" * 35 + " in text")
    out2, _ = _run_youtube(f"https://youtu.be/{YT_ID}", error=missing_key)
    assert "AIza" not in out2["error_message"]


def test_allowed_hosts_match_the_frontend_list():
    import json
    import subprocess
    from pathlib import Path

    from scrapers.single_post import _PLATFORM_ALLOWED_HOSTS

    frontend = Path(__file__).resolve().parents[2] / "frontend"
    proc = subprocess.run(
        ["node", "--input-type=module", "-e",
         "import * as m from './src/lib/checkpointPolicy.js'; console.log(JSON.stringify(m.PLATFORM_ALLOWED_HOSTS));"],
        cwd=str(frontend), capture_output=True, text=True, check=True,
    )
    js_hosts = json.loads(proc.stdout)
    assert {k: sorted(v) for k, v in js_hosts.items()} == {k: sorted(v) for k, v in _PLATFORM_ALLOWED_HOSTS.items()}


def test_tiktok_zero_views_succeeds_and_missing_views_returns_metric_unavailable():
    def _fake_call_zero(_workload, _actor, _input, run_meta=None):
        run_meta.update({"run_id": "run-zero", "cost_usd": 0.005, "finished_at": "2026-12-02T00:59:00Z"})
        return [{"id": "71234567890", "webVideoUrl": "https://www.tiktok.com/@brand/video/71234567890", "stats": {"playCount": 0, "diggCount": 0}}]

    with patch("competitors.apify_client._call_actor_with_failover", side_effect=_fake_call_zero):
        res = fetch_checkpoint_post_metrics("tiktok", "https://www.tiktok.com/@brand/video/71234567890", now_fn=_fixed_clock)
    assert res["ok"] is True
    assert res["metrics"]["actual_views"] == 0
    assert res["metrics"]["actual_likes"] == 0
    assert res["apify_run_id"] == "run-zero"
    assert res["cost_usd"] == 0.005
    assert res["observed_at"] == "2026-12-02T00:59:00Z"

    def _fake_call_missing(_workload, _actor, _input, run_meta=None):
        run_meta.update({"run_id": "run-missing", "cost_usd": 0.005})
        return [{"id": "71234567890", "webVideoUrl": "https://www.tiktok.com/@brand/video/71234567890", "stats": {"diggCount": 12}}]

    with patch("competitors.apify_client._call_actor_with_failover", side_effect=_fake_call_missing):
        res_missing = fetch_checkpoint_post_metrics("tiktok", "https://www.tiktok.com/@brand/video/71234567890", now_fn=_fixed_clock)
    assert res_missing["ok"] is False
    assert res_missing["metrics"] is None
    assert res_missing["error_code"] == "metric_unavailable"
    assert res_missing["retryable"] is True
    assert res_missing["observed_at"] == "2026-12-02T01:00:00Z"


def test_empty_dataset_provider_error_and_post_mismatch_fail_retryably():
    with patch("competitors.apify_client._call_actor_with_failover", return_value=[]):
        empty = fetch_checkpoint_post_metrics("tiktok", "https://www.tiktok.com/@brand/video/71234567890", now_fn=_fixed_clock)
    assert empty["ok"] is False
    assert empty["error_code"] == "empty_dataset"
    assert empty["retryable"] is True

    with patch("competitors.apify_client._call_actor_with_failover", return_value=[{"error": "rate_limited"}]):
        err_item = fetch_checkpoint_post_metrics("tiktok", "https://www.tiktok.com/@brand/video/71234567890", now_fn=_fixed_clock)
    assert err_item["ok"] is False
    assert err_item["error_code"] == "provider_error"
    assert err_item["retryable"] is True

    wrong_post = [{"id": "99999999999", "webVideoUrl": "https://www.tiktok.com/@other/video/99999999999", "stats": {"playCount": 500}}]
    with patch("competitors.apify_client._call_actor_with_failover", return_value=wrong_post):
        mismatch = fetch_checkpoint_post_metrics("tiktok", "https://www.tiktok.com/@brand/video/71234567890", now_fn=_fixed_clock)
    assert mismatch["ok"] is False
    assert mismatch["error_code"] == "post_mismatch"
    assert mismatch["retryable"] is True


def test_instagram_refresh_actor_real_row_shape_uses_ig_play_count_and_run_meta():
    captured = {}

    def _fake_call(workload, actor_id, run_input, run_meta=None):
        captured["workload"] = workload
        captured["actor_id"] = actor_id
        captured["run_input"] = run_input
        run_meta.update({
            "run_id": "ig-run-1",
            "cost_usd": 0.0015,
            "started_at": "2026-12-02T00:59:00Z",
            "finished_at": "2026-12-02T00:59:20Z",
        })
        return [
            {
                "code": "ABC123",
                "metrics": {
                    "ig_play_count": 2882,
                    "play_count": 3801,
                    "like_count": 140,
                    "comment_count": 12,
                    "share_count": 9,
                    "save_count": 33,
                },
                "metrics_availability": {"share_count": "available"},
            }
        ]

    url = "https://www.instagram.com/reel/ABC123/"
    with patch("competitors.apify_client._call_actor_with_failover", side_effect=_fake_call):
        res = fetch_checkpoint_post_metrics("instagram", url, now_fn=_fixed_clock)

    assert captured["workload"] == "instagram"
    assert captured["actor_id"] == "patient_discovery/instagram-reel-analytics-by-url"
    assert captured["run_input"] == {"postUrls": [url]}
    assert res["ok"] is True
    assert res["error_code"] is None
    assert res["error_message"] is None
    assert res["apify_run_id"] == "ig-run-1"
    assert res["cost_usd"] == 0.0015
    assert res["observed_at"] == "2026-12-02T00:59:20Z"
    assert res["metrics"] == {
        "actual_views": 2882,
        "actual_likes": 140,
        "actual_comments": 12,
        "actual_shares": 9,
        "actual_saves": 33,
    }


def test_instagram_zero_views_and_missing_ig_play_count():
    zero_row = [
        {
            "code": "ZERO1",
            "metrics": {"ig_play_count": 0, "like_count": 0, "comment_count": 0, "save_count": 0},
            "metrics_availability": {"share_count": "unavailable"},
        }
    ]
    with patch("competitors.apify_client._call_actor_with_failover", return_value=zero_row):
        res_zero = fetch_checkpoint_post_metrics("instagram", "https://www.instagram.com/reel/ZERO1/", now_fn=_fixed_clock)
    assert res_zero["ok"] is True
    assert res_zero["metrics"]["actual_views"] == 0
    assert res_zero["metrics"]["actual_shares"] is None

    missing_views_row = [
        {
            "code": "MISS1",
            "metrics": {"play_count": 999, "like_count": 10},
        }
    ]
    with (
        patch("competitors.apify_client._call_actor_with_failover", return_value=missing_views_row),
        patch("scrapers.instagram.downloader.fetch_single_post_by_shortcode", return_value=None),
    ):
        res_miss = fetch_checkpoint_post_metrics("instagram", "https://www.instagram.com/reel/MISS1/", now_fn=_fixed_clock)
    assert res_miss["ok"] is False
    assert res_miss["error_code"] == "metric_unavailable"
    assert "ig_play_count" in (res_miss["error_message"] or "")
    assert res_miss["retryable"] is True


def test_instagram_wrong_shortcode_and_actor_error_messages_preserved_without_tokens():
    wrong_ig = [{"code": "OTHER99", "metrics": {"ig_play_count": 1000, "like_count": 50}}]
    with (
        patch("competitors.apify_client._call_actor_with_failover", return_value=wrong_ig),
        patch("scrapers.instagram.downloader.fetch_single_post_by_shortcode", return_value=None),
    ):
        mismatch = fetch_checkpoint_post_metrics("instagram", "https://www.instagram.com/reel/ABC123/", now_fn=_fixed_clock)
    assert mismatch["ok"] is False
    assert mismatch["error_code"] == "post_mismatch"
    assert "ABC123" in (mismatch["error_message"] or "")
    assert "OTHER99" in (mismatch["error_message"] or "")
    assert mismatch["retryable"] is True

    with (
        patch(
            "competitors.apify_client._call_actor_with_failover",
            side_effect=RuntimeError("Field input.username is required (token apify_api_SECRET123456)"),
        ),
        patch("scrapers.instagram.downloader.fetch_single_post_by_shortcode", return_value=None),
    ):
        ig_err = fetch_checkpoint_post_metrics("instagram", "https://www.instagram.com/reel/ABC123/", now_fn=_fixed_clock)
    assert ig_err["ok"] is False
    assert ig_err["error_code"] == "scraper_error"
    assert "Field input.username is required" in (ig_err["error_message"] or "")
    assert "apify_api_SECRET123456" not in (ig_err["error_message"] or "")

    with patch(
        "competitors.apify_client._call_actor_with_failover",
        side_effect=RuntimeError("Actor timed out with Bearer supersecret.jwt.token"),
    ):
        tt_err = fetch_checkpoint_post_metrics(
            "tiktok", "https://www.tiktok.com/@brand/video/71234567890", now_fn=_fixed_clock
        )
    assert tt_err["ok"] is False
    assert tt_err["error_code"] == "scraper_error"
    assert "Actor timed out" in (tt_err["error_message"] or "")
    assert "supersecret.jwt.token" not in (tt_err["error_message"] or "")


def test_instagram_never_calls_instaloader_on_apify_failure_or_missing_views():
    with (
        patch("competitors.apify_client._call_actor_with_failover", side_effect=RuntimeError("apify down")),
        patch("scrapers.instagram.downloader.fetch_single_post_by_shortcode") as mock_instaloader,
    ):
        err_res = fetch_checkpoint_post_metrics("instagram", "https://www.instagram.com/reel/ABC123/", now_fn=_fixed_clock)
    assert err_res["ok"] is False
    assert err_res["error_code"] == "scraper_error"
    assert "apify down" in (err_res["error_message"] or "")
    mock_instaloader.assert_not_called()

    missing_row = [{"code": "ABC123", "metrics": {"play_count": 999, "like_count": 10}}]
    with (
        patch("competitors.apify_client._call_actor_with_failover", return_value=missing_row),
        patch("scrapers.instagram.downloader.fetch_single_post_by_shortcode") as mock_instaloader,
    ):
        miss_res = fetch_checkpoint_post_metrics("instagram", "https://www.instagram.com/reel/ABC123/", now_fn=_fixed_clock)
    assert miss_res["ok"] is False
    assert miss_res["error_code"] == "metric_unavailable"
    assert "ig_play_count" in (miss_res["error_message"] or "")
    mock_instaloader.assert_not_called()


# ---- A link that is not one post is refused before any paid call -------------------------------

NOT_POSTS = [
    ("facebook", "https://www.facebook.com/cosmetics.lk"),
    ("facebook", "https://www.facebook.com/"),
    ("youtube", "https://www.youtube.com/@cosmetics.lk"),
    ("youtube", "https://www.youtube.com/"),
    ("tiktok", "https://www.tiktok.com/@cosmetics.lk"),
    ("instagram", "https://www.instagram.com/cosmetics.lk/"),
]
POSTS = [
    ("facebook", "https://www.facebook.com/reel/1387225273343842/"),
    ("facebook", "https://www.facebook.com/cosmetics.lk/videos/1387225273343842"),
    ("facebook", "https://www.facebook.com/watch/?v=1387225273343842"),
    ("facebook", "https://fb.watch/abc123/"),
    ("facebook", "https://www.facebook.com/share/r/1AbCdEf/"),
    ("youtube", "https://www.youtube.com/shorts/dQw4w9WgXcQ"),
    ("youtube", "https://youtu.be/dQw4w9WgXcQ"),
    ("tiktok", "https://www.tiktok.com/@cosmetics.lk/video/7123456789"),
    ("tiktok", "https://vm.tiktok.com/ZMabc123/"),
    ("instagram", "https://www.instagram.com/reel/C9abc_12/"),
    ("instagram", "https://www.instagram.com/cosmetics.lk/reel/C9abc_12/"),
]


def test_a_profile_page_or_channel_is_refused_without_any_paid_call():
    from scrapers.single_post import post_url_problem

    with patch("competitors.apify_client._call_actor_with_failover") as apify, patch("scrapers.youtube.api._build_service") as yt:
        for platform, url in NOT_POSTS:
            assert post_url_problem(platform, url), url
            out = fetch_checkpoint_post_metrics(platform, url, now_fn=_fixed_clock)
            assert out["ok"] is False and out["error_code"] == "invalid_url" and out["retryable"] is False, url
        apify.assert_not_called()
        yt.assert_not_called()


def test_real_post_links_are_accepted_by_the_rule():
    from scrapers.single_post import post_url_problem

    for platform, url in POSTS:
        assert post_url_problem(platform, url) is None, url


def test_python_and_js_post_url_rules_agree():
    import json
    import subprocess
    from pathlib import Path

    from scrapers.single_post import post_url_problem

    cases = NOT_POSTS + POSTS + [
        ("youtube", "https://www.youtube.com/watch?v=short"),
        ("youtube", "https://www.youtube.com/live/dQw4w9WgXcQ"),
        ("youtube", "https://www.youtube.com/embed/dQw4w9WgXcQ"),
        ("facebook", "https://www.facebook.com/watch/"),
        ("facebook", "https://www.facebook.com/watch/?v=abc"),
        ("facebook", "https://fb.watch/"),
        ("tiktok", "https://vm.tiktok.com/"),
        ("tiktok", "https://www.tiktok.com/t/ZTabc123/"),
        ("instagram", "https://www.instagram.com/p/C9abc/"),
        ("instagram", "https://www.instagram.com/tv/C9abc/"),
        ("instagram", "https://www.instagram.com/explore/"),
    ]
    script = (
        "import {postUrlProblem as p} from './src/lib/checkpointPolicy.js';"
        "const cases = JSON.parse(process.argv[1]);"
        "console.log(JSON.stringify(cases.map(([pl,u]) => p(new URL(u), pl) === null)));"
    )
    frontend = Path(__file__).resolve().parents[2] / "frontend"
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", script, json.dumps(cases)],
        cwd=str(frontend), capture_output=True, text=True, check=True,
    )
    js_ok = json.loads(proc.stdout)
    py_ok = [post_url_problem(pl, u) is None for pl, u in cases]
    assert js_ok == py_ok, [c for c, a, b in zip(cases, js_ok, py_ok) if a != b]


# ---- The older refetch path must never turn a failure into "0 views" ---------------------------

def test_legacy_refetch_raises_instead_of_returning_zeros():
    import pytest

    from scrapers.single_post import refetch_single_post_metrics

    with patch("competitors.apify_client._call_actor_with_failover", return_value=[]):
        with pytest.raises(RuntimeError):
            refetch_single_post_metrics("tiktok", "https://www.tiktok.com/@a/video/1")
    with patch("competitors.apify_client._call_actor_with_failover", side_effect=RuntimeError("boom")):
        with pytest.raises(RuntimeError):
            refetch_single_post_metrics("tiktok", "https://www.tiktok.com/@a/video/1")


def test_legacy_refetch_reads_youtube_and_facebook_through_the_checkpoint_fetcher():
    from scrapers.single_post import refetch_single_post_metrics

    resp = {"items": [{"id": YT_ID, "statistics": {"viewCount": "1358", "likeCount": "15", "commentCount": "2"}}]}
    with patch("scrapers.youtube.api._build_service", return_value=_FakeYouTube(resp)):
        got = refetch_single_post_metrics("youtube", f"https://youtu.be/{YT_ID}")
    assert got["actual_views"] == 1358 and got["actual_likes"] == 15 and got["actual_shares"] == 0

    with patch("scrapers.youtube.api._build_service", return_value=_FakeYouTube({"items": []})):
        import pytest

        with pytest.raises(RuntimeError):
            refetch_single_post_metrics("youtube", f"https://youtu.be/{YT_ID}")
