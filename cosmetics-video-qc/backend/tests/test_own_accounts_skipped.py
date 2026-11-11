"""P4.4 — own accounts are not scraped anywhere (tables and columns stay)."""

from unittest.mock import MagicMock, patch

from competitors import ingest_competitor
from scrapers import scheduler as scraper_scheduler
from scrapers import run_scraper


class FakeDb:
    def __init__(self, rows_by_table):
        self.rows_by_table = rows_by_table

    def table(self, name):
        rows = self.rows_by_table.get(name, [])
        table = MagicMock()
        table.select.return_value.execute.return_value.data = list(rows)
        table.select.return_value.eq.return_value.execute.return_value.data = list(rows)
        return table


OWN_TABLES = {
    "own_accounts": [{"platform": "instagram", "handle": "https://www.instagram.com/cosmetics.lk"}],
    "own_account_config": [{"platform": "tiktok", "handle": "@cosmetics.lk"}],
}


def test_is_own_account_matches_urls_at_signs_and_the_brand_label():
    from scrapers import config

    with patch.object(config, "get_db", return_value=FakeDb(OWN_TABLES)):
        own = config.own_account_handles()

    assert config.is_own_account("instagram", "https://www.instagram.com/cosmetics.lk/", own)
    assert config.is_own_account("tiktok", "@Cosmetics.LK", own)
    # The brand label is always treated as an own account, on every platform.
    assert config.is_own_account("facebook", "cosmetics.lk", own)
    assert not config.is_own_account("instagram", "spacelyon", own)


def test_ingest_all_active_competitors_never_targets_an_own_account():
    competitor_rows = [
        {"name": "cosmetics.lk", "platform": "instagram", "handle": "https://www.instagram.com/cosmetics.lk"},
        {"name": "Spa Ceylon", "platform": "instagram", "handle": "https://www.instagram.com/spacelyon"},
    ]
    with patch.object(ingest_competitor, "get_db", return_value=FakeDb({"competitors": competitor_rows})), \
            patch("scrapers.config.get_db", return_value=FakeDb(OWN_TABLES)):
        targets = ingest_competitor._active_targets()

    # P5 STEP 2: targets are dicts that carry the brand name, one per brand+platform.
    assert targets == [{
        "platform": "instagram",
        "handle": "https://www.instagram.com/spacelyon",
        "name": "Spa Ceylon",
        "is_own": False,
    }]


def test_the_dry_run_plan_skips_an_own_account():
    with patch("scrapers.config.get_db", return_value=FakeDb(OWN_TABLES)):
        plan = ingest_competitor.build_scrape_plan(platform="instagram", account="cosmetics.lk", n=3)

    assert plan == []


def test_ingest_competitor_returns_skipped_without_calling_a_scraper():
    with patch.object(ingest_competitor, "_is_own_target", return_value=True), \
            patch("competitors.apify_client.fetch_competitor_posts") as fetch:
        result = ingest_competitor.ingest_competitor("instagram", "cosmetics.lk", n=3)

    fetch.assert_not_called()
    assert result["skipped"] is True
    assert result["added"] == 0


def test_ingest_competitor_ads_returns_skipped_without_calling_a_scraper():
    with patch.object(ingest_competitor, "_is_own_target", return_value=True), \
            patch("competitors.apify_client.fetch_competitor_ads") as fetch:
        result = ingest_competitor.ingest_competitor_ads("instagram", "cosmetics.lk", n=3)

    fetch.assert_not_called()
    assert result["skipped"] is True


def test_run_scraper_never_calls_a_scraper_for_an_own_account():
    logged = []
    with patch.object(run_scraper, "get_own_account_handle", return_value=None), \
            patch.object(run_scraper, "is_own_account", return_value=True), \
            patch.object(run_scraper, "_log_run", side_effect=lambda *a, **k: logged.append((a, k))), \
            patch("scrapers.tiktok.downloader.fetch_account_posts",
                  side_effect=AssertionError("a scraper must not be called for an own account")):
        result = run_scraper.run("tiktok", "account", "cosmetics.lk", n=5)

    assert result["skipped"] is True
    assert result["added"] == 0
    assert logged and logged[0][0][3] == "skipped"
    assert logged[0][1]["run_type"] == "own_account_disabled"


def test_the_scheduler_drops_own_account_jobs_and_runs_the_rest():
    jobs = [
        {"platform": "instagram", "source": "account", "query": "cosmetics.lk", "n": 5},
        {"platform": "instagram", "source": "account", "query": "spacelyon", "n": 5},
        {"platform": "tiktok", "source": "hashtag", "query": "skincare", "n": 5},
    ]
    own = {"instagram": {"cosmetics.lk"}, "tiktok": {"cosmetics.lk"}}

    runnable, skipped = scraper_scheduler.split_own_account_jobs(jobs, own)

    assert skipped == [jobs[0]]
    assert runnable == [jobs[1], jobs[2]]


def test_run_all_jobs_calls_no_scraper_for_an_own_account_job():
    jobs = [
        {"platform": "instagram", "source": "account", "query": "cosmetics.lk", "n": 5},
        {"platform": "tiktok", "source": "hashtag", "query": "skincare", "n": 5},
    ]
    with patch.object(scraper_scheduler, "get_jobs", return_value=jobs), \
            patch.object(scraper_scheduler, "own_account_handles", return_value={"instagram": {"cosmetics.lk"}}), \
            patch.object(scraper_scheduler, "run_checkpoint_evaluation"), \
            patch.object(scraper_scheduler, "run_scraper") as run_scraper_mock:
        scraper_scheduler.run_all_jobs()

    run_scraper_mock.assert_called_once()
    assert run_scraper_mock.call_args.kwargs["query"] == "skincare"


def test_the_own_account_tables_and_columns_still_exist():
    from pathlib import Path

    schema = (Path(__file__).resolve().parents[1] / "db" / "supabase_schema.sql").read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS own_accounts" in schema
    assert "CREATE TABLE IF NOT EXISTS own_account_config" in schema
    assert "CREATE TABLE IF NOT EXISTS own_account_snapshots" in schema
    assert "DROP TABLE" not in schema.upper().replace("DROP TABLE IF EXISTS TEMP", "")


# ---------------------------------------------------------------- P18 ---

def test_an_explicit_is_own_brand_is_kept_as_a_scan_target():
    """Settings > Our brands rows (is_own=true) must be scanned, even when the handle
    matches the legacy own-account tables/label. The legacy guard still applies to rows
    that are not explicitly flagged."""
    competitor_rows = [
        {"name": "Cosmetics.lk", "platform": "instagram",
         "handle": "https://www.instagram.com/cosmetics.lk", "is_own": True},
        {"name": "Spa Ceylon", "platform": "instagram",
         "handle": "https://www.instagram.com/spacelyon", "is_own": False},
    ]
    with patch.object(ingest_competitor, "get_db", return_value=FakeDb({"competitors": competitor_rows})), \
            patch("scrapers.config.get_db", return_value=FakeDb(OWN_TABLES)):
        targets = ingest_competitor._active_targets()

    assert targets == [
        {"platform": "instagram", "handle": "https://www.instagram.com/cosmetics.lk",
         "name": "Cosmetics.lk", "is_own": True},
        {"platform": "instagram", "handle": "https://www.instagram.com/spacelyon",
         "name": "Spa Ceylon", "is_own": False},
    ]


def test_allow_own_bypasses_the_legacy_safeguard_without_an_apify_call():
    with patch.object(ingest_competitor, "_is_own_target", return_value=True), \
            patch.object(ingest_competitor, "_already_snapshotted_today", return_value=False), \
            patch("competitors.apify_client.fetch_competitor_posts", return_value=[]) as fetch, \
            patch.object(ingest_competitor, "_log_run", return_value="run-own"), \
            patch.object(ingest_competitor, "_write_account_snapshot"):
        result = ingest_competitor.ingest_competitor(
            "instagram", "cosmetics.lk", n=3, allow_own=True,
        )

    fetch.assert_called_once()
    assert result["skipped"] is False
    assert result["added"] == 0


def test_allow_own_is_false_by_default_and_keeps_the_safeguard():
    with patch.object(ingest_competitor, "_is_own_target", return_value=True), \
            patch("competitors.apify_client.fetch_competitor_posts") as fetch:
        result = ingest_competitor.ingest_competitor("instagram", "cosmetics.lk", n=3)

    fetch.assert_not_called()
    assert result["skipped"] is True
