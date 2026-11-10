"""P7 STEP 1 — the backfill is a dry-run by default and respects the cap."""

import sys
from unittest.mock import patch

from db import backfill_post_media as backfill


def test_estimate_groups_by_platform():
    targets = [
        {"platform": "instagram", "handle": "a", "name": "A"},
        {"platform": "tiktok", "handle": "b", "name": "B"},
        {"platform": "facebook", "handle": "c", "name": "C"},
    ]
    estimate = backfill.estimate(targets, 2)
    assert estimate["instagram"]["targets"] == 1
    assert estimate["instagram"]["posts"] == 2
    assert estimate["tiktok"]["usd"] > 0
    assert estimate["facebook"]["usd"] > 0


def test_dry_run_does_not_call_ingest(monkeypatch, capsys):
    targets = [{"platform": "facebook", "handle": "https://facebook.com/x", "name": "X"}]
    monkeypatch.setattr(backfill, "_targets", lambda _platform: targets)
    monkeypatch.setattr(sys, "argv", ["backfill_post_media", "--legacy", "--limit", "2", "--cap-usd", "1.00"])
    with patch.object(backfill, "ingest_competitor") as ingest:
        assert backfill.main() == 0
        ingest.assert_not_called()
    assert "Dry run only" in capsys.readouterr().out


def test_cap_stops_before_the_estimate_exceeds_it(monkeypatch, capsys):
    targets = [{"platform": "facebook", "handle": "https://facebook.com/x", "name": "X"}]
    monkeypatch.setattr(backfill, "_targets", lambda _platform: targets)
    monkeypatch.setattr(sys, "argv", ["backfill_post_media", "--legacy", "--limit", "10", "--cap-usd", "0.001"])
    assert backfill.main() == 2
    assert "exceeds" in capsys.readouterr().out


def test_apply_calls_ingest_and_stops_at_the_cap(monkeypatch, capsys):
    targets = [
        {"platform": "facebook", "handle": "https://facebook.com/a", "name": "A"},
        {"platform": "facebook", "handle": "https://facebook.com/b", "name": "B"},
    ]
    monkeypatch.setattr(backfill, "_targets", lambda _platform: targets)
    monkeypatch.setattr(
        sys,
        "argv",
        ["backfill_post_media", "--legacy", "--apply", "--limit", "1", "--cap-usd", "0.006"],
    )
    with patch.object(backfill, "ingest_competitor", return_value={"added": 1, "error": None}) as ingest:
        assert backfill.main() == 0
        assert ingest.call_count == 1
    assert "estimated spend" in capsys.readouterr().out
