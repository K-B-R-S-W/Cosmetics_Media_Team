from __future__ import annotations

from datetime import datetime, timezone

import pytest

from scrapers.single_post import fetch_checkpoint_post_metrics
from scrapers.stub_checkpoint_scraper import (
    select_checkpoint_scraper,
    stub_fetch_checkpoint_post_metrics,
)

FIXED_NOW = datetime(2026, 12, 2, 1, 0, 0, tzinfo=timezone.utc)


def _fixed_clock():
    return FIXED_NOW


def test_normal_run_can_never_select_or_invoke_stub_scraper():
    for non_test_flag in (False, None, 0, 1, "true", "yes"):
        assert select_checkpoint_scraper(is_test=non_test_flag, use_stub=True) is fetch_checkpoint_post_metrics
        assert select_checkpoint_scraper(is_test=non_test_flag, use_stub=False) is fetch_checkpoint_post_metrics
        with pytest.raises(PermissionError):
            stub_fetch_checkpoint_post_metrics(
                "tiktok",
                "https://www.tiktok.com/@brand/video/71234567890",
                is_test=non_test_flag,
                now_fn=_fixed_clock,
            )

    assert select_checkpoint_scraper(is_test=True, use_stub=False) is fetch_checkpoint_post_metrics
    assert select_checkpoint_scraper(is_test=True, use_stub=True) is stub_fetch_checkpoint_post_metrics


def test_stub_scraper_deterministic_scenarios_and_sequences():
    ok = stub_fetch_checkpoint_post_metrics(
        "instagram",
        "https://www.instagram.com/reel/stub-ok/",
        is_test=True,
        now_fn=_fixed_clock,
    )
    assert ok["ok"] is True
    assert ok["metrics"]["actual_views"] == 15000
    assert ok["cost_usd"] == 0.0
    assert ok["observed_at"] == "2026-12-02T01:00:00Z"

    zero = stub_fetch_checkpoint_post_metrics(
        "tiktok",
        "https://www.tiktok.com/@brand/video/stub-zero-views",
        is_test=True,
        now_fn=_fixed_clock,
    )
    assert zero["ok"] is True
    assert zero["metrics"]["actual_views"] == 0

    missing = stub_fetch_checkpoint_post_metrics(
        "tiktok",
        "https://www.tiktok.com/@brand/video/stub-missing-views",
        is_test=True,
        now_fn=_fixed_clock,
    )
    assert missing["ok"] is False
    assert missing["metrics"] is None
    assert missing["error_code"] == "metric_unavailable"
    assert missing["retryable"] is True

    seq_a1 = stub_fetch_checkpoint_post_metrics(
        "instagram",
        "https://www.instagram.com/reel/ABC123/",
        is_test=True,
        attempt=1,
        sequence=["retryable_error", "ok"],
        observed_at="2026-12-02T06:00:01Z",
        now_fn=_fixed_clock,
    )
    seq_a2 = stub_fetch_checkpoint_post_metrics(
        "instagram",
        "https://www.instagram.com/reel/ABC123/",
        is_test=True,
        attempt=2,
        sequence=["retryable_error", "ok"],
        observed_at="2026-12-02T06:00:01Z",
        now_fn=_fixed_clock,
    )
    assert seq_a1["ok"] is False and seq_a1["retryable"] is True
    assert seq_a2["ok"] is True and seq_a2["observed_at"] == "2026-12-02T06:00:01Z"

    yt = stub_fetch_checkpoint_post_metrics(
        "youtube",
        "https://www.youtube.com/shorts/abc",
        is_test=True,
        now_fn=_fixed_clock,
    )
    assert yt["ok"] is True
    other = stub_fetch_checkpoint_post_metrics(
        "snapchat",
        "https://www.snapchat.com/spotlight/abc",
        is_test=True,
        now_fn=_fixed_clock,
    )
    assert other["ok"] is False and other["error_code"] == "unsupported_platform"
