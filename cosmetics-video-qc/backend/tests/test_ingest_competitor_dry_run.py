"""P4.1: the ingest_competitor --dry-run plan must describe work without scraping or writing."""

import sys
from unittest.mock import patch

import pytest

from competitors.ingest_competitor import build_scrape_plan, main, print_scrape_plan

SECRET = "apify-secret-value-should-never-be-printed"


def test_plan_reports_counts_and_ad_platform_without_scraping():
    targets = [
        {"platform": "instagram", "handle": "brand_a", "name": "Brand A"},
        {"platform": "tiktok", "handle": "brand_b", "name": "Brand B"},
    ]
    with patch("competitors.ingest_competitor._active_targets", return_value=targets), \
         patch("competitors.ingest_competitor._token_state", return_value=("APIFY_API_TOKEN_INSTAGRAM", True)), \
         patch("competitors.ingest_competitor._already_snapshotted_today", return_value=False), \
         patch("competitors.ingest_competitor.get_db") as get_db:
        plan = build_scrape_plan(n=10, all_active=True, include_ads=True)

    get_db.assert_not_called()
    assert [(p["platform"], p["account"]) for p in plan] == [("instagram", "brand_a"), ("tiktok", "brand_b")]
    assert [p["planned_posts"] for p in plan] == [10, 10]
    assert [p["ad_platform"] for p in plan] == ["meta", "tiktok"]
    assert [p["planned_ads"] for p in plan] == [10, 10]
    assert plan[0]["post_key_name"] == "APIFY_API_TOKEN_INSTAGRAM"


def test_plan_marks_youtube_fallback_key_name_only():
    with patch("competitors.ingest_competitor._token_state", return_value=("APIFY_API_TOKEN_YOUTUBE", False)), \
         patch("competitors.ingest_competitor._already_snapshotted_today", return_value=False), \
         patch("config.provider_settings.resolve_provider_value", return_value=""):
        plan = build_scrape_plan(platform="youtube", account="UC123", n=3)

    assert plan[0]["post_token_set"] is False
    assert plan[0]["fallback_key_name"] == "YOUTUBE_API_KEY"
    assert plan[0]["fallback_token_set"] is False
    assert plan[0]["ad_platform"] is None
    assert plan[0]["planned_ads"] == 0


def test_plan_zeroes_counts_for_account_snapshotted_today():
    with patch("competitors.ingest_competitor._token_state", return_value=("APIFY_API_TOKEN_INSTAGRAM", True)), \
         patch("competitors.ingest_competitor._already_snapshotted_today", return_value=True):
        plan = build_scrape_plan(platform="instagram", account="brand_a", n=10, include_ads=True)

    assert plan[0]["planned_posts"] == 0
    assert plan[0]["planned_ads"] == 0
    assert plan[0]["snapshot_today"] is True


def test_print_plan_never_prints_a_token_value(capsys):
    with patch("competitors.ingest_competitor._get_tokens", return_value=(SECRET, "")), \
         patch("competitors.ingest_competitor._already_snapshotted_today", return_value=False):
        print_scrape_plan(build_scrape_plan(platform="instagram", account="brand_a", n=3, include_ads=True))
    out = capsys.readouterr().out
    assert SECRET not in out
    assert "APIFY_API_TOKEN_INSTAGRAM set" in out
    assert "APIFY_API_TOKEN_META_ADS set" in out
    assert "planned posts per platform: {'instagram': 3} total=3" in out


def test_snapshot_lookup_failure_keeps_the_plan():
    with patch("competitors.ingest_competitor._token_state", return_value=("APIFY_API_TOKEN_TIKTOK", True)), \
         patch("competitors.ingest_competitor._already_snapshotted_today", side_effect=RuntimeError("db down")):
        plan = build_scrape_plan(platform="tiktok", account="brand_b", n=3)
    assert plan[0]["snapshot_today"] is None
    assert plan[0]["planned_posts"] == 3


def test_plan_ignores_empty_targets():
    with patch("competitors.ingest_competitor._active_targets", return_value=[]):
        assert build_scrape_plan(n=10, all_active=True) == []
    assert build_scrape_plan(platform=None, account="") == []



def test_main_dry_run_prints_plan_and_calls_no_scraper(capsys):
    with patch.object(sys, "argv", ["ingest_competitor", "--platform", "tiktok", "--account", "brand_b", "--n", "3", "--dry-run"]), \
         patch("competitors.ingest_competitor._token_state", return_value=("APIFY_API_TOKEN_TIKTOK", True)), \
         patch("competitors.ingest_competitor._already_snapshotted_today", return_value=False), \
         patch("competitors.ingest_competitor.ingest_competitor") as posts, \
         patch("competitors.ingest_competitor.ingest_competitor_ads") as ads, \
         patch("competitors.ingest_competitor.ingest_all_active_competitors") as batch:
        main()

    posts.assert_not_called()
    ads.assert_not_called()
    batch.assert_not_called()
    out = capsys.readouterr().out
    assert "[DRY-RUN] platform=tiktok account=brand_b posts=3 ads=none" in out


def test_main_dry_run_all_uses_active_targets(capsys):
    with patch.object(sys, "argv", ["ingest_competitor", "--all", "--n", "10", "--dry-run", "--ads"]), \
         patch("competitors.ingest_competitor._active_targets", return_value=[
             {"platform": "instagram", "handle": "brand_a", "name": "Brand A"},
         ]), \
         patch("competitors.ingest_competitor._token_state", return_value=("APIFY_API_TOKEN_X", True)), \
         patch("competitors.ingest_competitor._already_snapshotted_today", return_value=False), \
         patch("competitors.ingest_competitor.ingest_all_active_competitors") as batch:
        main()

    batch.assert_not_called()
    out = capsys.readouterr().out
    assert "posts=10 ads=10 (meta" in out
    assert "planned posts per platform: {'instagram': 10} total=10" in out


def test_main_without_dry_run_still_calls_the_ingest_path():
    with patch.object(sys, "argv", ["ingest_competitor", "--platform", "instagram", "--account", "brand_a", "--n", "3"]), \
         patch("competitors.ingest_competitor.ingest_competitor", return_value={"added": 3}) as posts:
        main()

    posts.assert_called_once()
    assert posts.call_args.kwargs.get("force") is False


def test_main_requires_an_account_without_all():
    with patch.object(sys, "argv", ["ingest_competitor", "--platform", "instagram"]), \
         pytest.raises(SystemExit):
        main()
