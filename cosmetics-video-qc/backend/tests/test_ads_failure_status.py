"""P18: a failed Meta ad capture must be recorded and surfaced as a failure.

Before this, ingest_competitor_ads called fetch_competitor_ads without page_url/page_id;
the Meta input builder raised, the exception was recorded as "error" in scraper_runs, but
the CLI printed nothing and exited 0, so wrappers logged the run as a success with 0 ads.
"""
from unittest.mock import patch

from competitors.ingest_competitor import ingest_competitor_ads


def test_meta_ad_capture_failure_is_recorded_as_error():
    with patch("competitors.ingest_competitor._is_own_target", return_value=False), \
         patch("competitors.apify_client.fetch_competitor_ads",
               side_effect=ValueError("Meta ad capture needs the competitor's Facebook page link or page id")), \
         patch("competitors.ingest_competitor._insert_ads", return_value=0) as insert, \
         patch("competitors.ingest_competitor._log_run", return_value="run-1") as log:
        result = ingest_competitor_ads("facebook", "https://www.facebook.com/example", 20)

    assert result["added"] == 0
    assert "Meta ad capture needs" in result["error"]
    insert.assert_called_once_with([], insert_only=False)
    log.assert_called_once()
    # _log_run(platform, account, posts_added, status, error_msg, ...)
    assert log.call_args.args[3] == "error"
    assert "Meta ad capture needs" in log.call_args.args[4]


def test_a_successful_ad_capture_is_recorded_as_success():
    ad = {"ad_id": "1", "platform": "meta"}
    with patch("competitors.ingest_competitor._is_own_target", return_value=False), \
         patch("competitors.apify_client.fetch_competitor_ads", return_value=[ad]), \
         patch("competitors.ingest_competitor._insert_ads", return_value=1), \
         patch("competitors.ingest_competitor._log_run", return_value="run-2") as log:
        result = ingest_competitor_ads("facebook", "https://www.facebook.com/example", 20)

    assert result["added"] == 1
    assert result["error"] is None
    assert log.call_args.args[3] == "success"
