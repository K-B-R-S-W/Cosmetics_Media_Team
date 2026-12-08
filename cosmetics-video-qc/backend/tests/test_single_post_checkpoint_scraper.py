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

        fb = fetch_checkpoint_post_metrics("facebook", "https://www.facebook.com/reel/12345", now_fn=_fixed_clock)
        assert fb["ok"] is False
        assert fb["error_code"] == "unsupported_platform"

        yt = fetch_checkpoint_post_metrics("youtube", "https://www.youtube.com/shorts/dQw4w9WgXcQ", now_fn=_fixed_clock)
        assert yt["ok"] is False
        assert yt["error_code"] == "unsupported_platform"

        mock_call.assert_not_called()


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
