"""P20a - our own brands (competitors.is_own = true) are scanned.

The legacy own-account guard stays for every other row, so this file covers both sides:
an explicitly flagged own brand is a first-class scan target, while an unflagged row that
merely matches the own-account config is still skipped with a reason.
"""

from __future__ import annotations

import logging
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from competitors import ingest_competitor
from competitors.apify_client import fetch_competitor_posts


def _patched_ingest(fetch, is_own):
    """Isolate the guard: no Apify, no DB writes, no classification."""
    return [
        patch("competitors.apify_client.fetch_competitor_posts", fetch),
        patch("competitors.apify_client.fetch_instagram_profile_stats", return_value={}),
        patch("scrapers.config.is_own_account", return_value=is_own),
        patch.object(ingest_competitor, "get_db", return_value=MagicMock()),
        patch.object(ingest_competitor, "_insert_posts_with_history", return_value=0),
        patch.object(ingest_competitor, "_classify_posts", return_value={}),
        patch.object(ingest_competitor, "_update_post_classification"),
        patch.object(ingest_competitor, "_record_classifier_usage"),
        patch.object(ingest_competitor, "_log_run", return_value="run-1"),
        patch.object(ingest_competitor, "_write_account_snapshot"),
    ]


def _run_ingest(allow_own, is_own):
    fetch = MagicMock(return_value=[])
    patches = _patched_ingest(fetch, is_own)
    for ctx in patches:
        ctx.start()
    try:
        result = ingest_competitor.ingest_competitor(
            "instagram", "cosmetics.lk", n=3, force=True, allow_own=allow_own,
        )
    finally:
        for ctx in reversed(patches):
            ctx.stop()
    return result, fetch


def test_an_is_own_brand_with_the_own_handle_is_scanned():
    result, fetch = _run_ingest(allow_own=True, is_own=True)

    fetch.assert_called_once()
    assert result["skipped"] is False
    assert fetch.call_args.kwargs["allow_own"] is True


def test_a_normal_competitor_is_unaffected():
    result, fetch = _run_ingest(allow_own=False, is_own=False)

    fetch.assert_called_once()
    assert result["skipped"] is False


def test_an_is_own_false_row_with_the_own_handle_is_still_skipped(caplog):
    with caplog.at_level(logging.INFO, logger="competitors.ingest"):
        result, fetch = _run_ingest(allow_own=False, is_own=True)

    fetch.assert_not_called()
    assert result["skipped"] is True
    assert result["added"] == 0


def test_the_skip_log_names_the_reason(caplog):
    with caplog.at_level(logging.INFO, logger="competitors.ingest"):
        _run_ingest(allow_own=False, is_own=True)

    message = " ".join(record.getMessage() for record in caplog.records)
    assert "Skipping own account" in message
    assert "competitors.is_own is false" in message
    assert "own-account config" in message


def test_fetch_competitor_posts_keeps_the_guard_and_logs_it(caplog):
    with patch("scrapers.config.is_own_account", return_value=True), \
            patch("competitors.apify_client._call_actor_with_failover") as actor, \
            caplog.at_level(logging.INFO, logger="competitors.apify"):
        posts = fetch_competitor_posts("instagram", "cosmetics.lk", 3)

    actor.assert_not_called()
    assert posts == []
    assert "allow_own is false" in " ".join(r.getMessage() for r in caplog.records)


def test_fetch_competitor_posts_scrapes_when_allow_own_is_true():
    with patch("scrapers.config.is_own_account", return_value=True), \
            patch("competitors.apify_client._call_actor_with_failover", return_value=[]) as actor:
        posts = fetch_competitor_posts("instagram", "cosmetics.lk", 3, allow_own=True)

    actor.assert_called_once()
    assert posts == []


def test_ingest_all_passes_allow_own_only_for_is_own_targets():
    targets = [
        {"platform": "instagram", "handle": "cosmetics.lk", "name": "Cosmetics.lk", "is_own": True},
        {"platform": "instagram", "handle": "spacelyon", "name": "Spa Ceylon", "is_own": False},
    ]
    calls = []

    def fake_ingest(platform, handle, n, **kwargs):
        calls.append(kwargs.get("allow_own"))
        return {"added": 0, "skipped": False, "run_id": "r-1", "skipped_items": 0}

    with patch.object(ingest_competitor, "_active_targets", return_value=targets), \
            patch.object(ingest_competitor, "get_db", return_value=MagicMock()), \
            patch.object(ingest_competitor, "ingest_competitor", side_effect=fake_ingest):
        ingest_competitor.ingest_all_active_competitors(n=3, force=True)

    assert calls == [True, False]


def test_check_run_carries_the_is_own_flag_without_filtering_it():
    rows = [
        {"id": "own-ig", "name": "Cosmetics.lk", "platform": "instagram",
         "handle": "cosmetics.lk", "profile_url": None, "is_own": True},
        {"id": "own-tt", "name": "Cosmetics.lk", "platform": "tiktok",
         "handle": "cosmetics.lk", "profile_url": None, "is_own": True},
    ]
    table = MagicMock()
    table.select.return_value = table
    table.eq.return_value = table
    table.limit.return_value = table
    table.execute.return_value = SimpleNamespace(data=rows)
    db = MagicMock()
    db.table.return_value = table

    from competitors.check_run import load_competitors

    brands = load_competitors(db, ["own-ig"])

    assert [brand["name"] for brand in brands] == ["Cosmetics.lk"]
    assert brands[0]["is_own"] is True
    assert len(brands[0]["platform_rows"]) == 2

def test_only_own_scans_and_plans_only_is_own_rows(monkeypatch):
    targets = [
        {"platform": "instagram", "handle": "https://instagram.com/cosmetics.lk", "name": "Cosmetics.lk", "is_own": True},
        {"platform": "tiktok", "handle": "https://tiktok.com/@spa", "name": "Spa Ceylon", "is_own": False},
    ]
    monkeypatch.setattr(ingest_competitor, "_active_targets", lambda: targets)
    calls = []

    def fake_ingest(platform, handle, n, **kwargs):
        calls.append((platform, kwargs.get("allow_own")))
        return {"added": 0, "skipped": False, "run_id": "r", "skipped_items": 0}

    monkeypatch.setattr(ingest_competitor, "ingest_competitor", fake_ingest)
    monkeypatch.setattr(ingest_competitor, "get_db", lambda: MagicMock())
    ingest_competitor.ingest_all_active_competitors(n=20, force=True, only_own=True)
    assert calls == [("instagram", True)]
