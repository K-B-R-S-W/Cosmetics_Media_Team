"""P37: a transient network failure on one target is retried and never stops the run."""

from unittest.mock import MagicMock, patch

import httpx

from competitors import ingest_competitor as ing


def _patches(fetch):
    return [
        patch("competitors.apify_client.fetch_competitor_posts", side_effect=fetch),
        # ingest_competitor imports this inside the function; without the patch the
        # test makes a real paid profile call and depends on the live account balance.
        patch("competitors.apify_client.fetch_instagram_profile_stats", return_value=None),
        patch("scrapers.config.is_own_account", return_value=False),
        patch.object(ing, "get_db", return_value=MagicMock()),
        patch.object(ing, "_insert_posts_with_history", return_value=0),
        patch.object(ing, "_log_run", return_value="run-1"),
        patch.object(ing, "_write_account_snapshot"),
        patch.object(ing.time, "sleep", return_value=None),
    ]


def test_connect_error_is_retried_three_times_then_succeeds():
    calls = []

    def fetch(*_args, **_kwargs):
        calls.append(1)
        if len(calls) < 3:
            raise httpx.ConnectError("getaddrinfo failed")
        return []

    patches = _patches(fetch)
    for ctx in patches:
        ctx.start()
    try:
        result = ing.ingest_competitor("instagram", "https://instagram.com/x", 10, force=True)
    finally:
        for ctx in reversed(patches):
            ctx.stop()

    assert len(calls) == 3
    assert result["error"] is None


def test_one_failed_target_does_not_stop_the_next_and_is_named_in_the_summary():
    targets = [
        {"platform": "instagram", "handle": "https://instagram.com/bad", "name": "Bad Brand", "is_own": False},
        {"platform": "instagram", "handle": "https://instagram.com/good", "name": "Good Brand", "is_own": False},
    ]

    def fetch(_platform, account, *_args, **_kwargs):
        if "bad" in account:
            raise httpx.ConnectError("getaddrinfo failed")
        return []

    patches = [
        patch.object(ing, "_active_targets", return_value=targets),
        patch("competitors.apify_client.fetch_competitor_posts", side_effect=fetch),
        patch("competitors.apify_client.fetch_instagram_profile_stats", return_value=None),
        patch("scrapers.config.is_own_account", return_value=False),
        patch.object(ing, "get_db", return_value=MagicMock()),
        patch.object(ing, "_insert_posts_with_history", return_value=0),
        patch.object(ing, "_log_run", return_value="run-1"),
        patch.object(ing, "_write_account_snapshot"),
        patch.object(ing.time, "sleep", return_value=None),
    ]
    for ctx in patches:
        ctx.start()
    try:
        result = ing.ingest_all_active_competitors(n=10, force=True)
    finally:
        for ctx in reversed(patches):
            ctx.stop()

    assert any("Bad Brand" in error for error in result["errors"])
    assert any("getaddrinfo" in error for error in result["errors"])
    assert len(result["per_target"]) == 2
