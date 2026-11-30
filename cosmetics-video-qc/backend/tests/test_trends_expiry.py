"""Retention: 30-day shortlist, 30-day play reset, 60-day hard cap, object-only delete."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from trends.video_save import (
    delete_video_object,
    expires_after_play,
    expires_after_shortlist,
    video_key,
)

SHORTLISTED = datetime(2026, 11, 1, 0, 0, tzinfo=timezone.utc)


def test_shortlist_expiry_is_thirty_days():
    assert expires_after_shortlist(SHORTLISTED) == SHORTLISTED + timedelta(days=30)


def test_a_play_resets_to_thirty_days_from_the_play():
    played = SHORTLISTED + timedelta(days=10)
    assert expires_after_play(SHORTLISTED, played) == played + timedelta(days=30)


def test_a_late_play_is_capped_sixty_days_after_shortlist():
    # Day 40 + 30 would be day 70; the hard cap holds it at day 60.
    played = SHORTLISTED + timedelta(days=40)
    assert expires_after_play(SHORTLISTED, played) == SHORTLISTED + timedelta(days=60)


def test_a_play_on_day_59_still_stops_at_the_hard_cap():
    played = SHORTLISTED + timedelta(days=59)
    assert expires_after_play(SHORTLISTED, played) == SHORTLISTED + timedelta(days=60)


def test_the_reset_never_exceeds_the_cap_even_on_day_zero():
    for day in (0, 1, 15, 29, 30, 31, 45, 59, 60):
        played = SHORTLISTED + timedelta(days=day)
        expiry = expires_after_play(SHORTLISTED, played)
        assert expiry <= SHORTLISTED + timedelta(days=60)
        assert expiry >= played


def test_delete_refuses_any_key_outside_trends_videos(monkeypatch):
    calls = []
    import storage.s3 as s3

    monkeypatch.setattr(s3, "is_configured", lambda: True)
    monkeypatch.setattr(s3, "delete", lambda key: calls.append(key))

    assert delete_video_object("trends/videos/abc.mp4") is True
    # An upload, a cover, a competitor object, and a prefix-less key are all refused.
    assert delete_video_object("uploads/videos/abc.mp4") is False
    assert delete_video_object("trends/covers/abc.jpg") is False
    assert delete_video_object("competitor-ads/previews/x.jpg") is False
    assert delete_video_object("videos/abc.mp4") is False
    assert delete_video_object("") is False
    assert calls == ["trends/videos/abc.mp4"]


def test_delete_reports_false_when_storage_is_unconfigured(monkeypatch):
    import storage.s3 as s3

    monkeypatch.setattr(s3, "is_configured", lambda: False)
    assert delete_video_object("trends/videos/abc.mp4") is False


def test_video_key_is_under_the_trends_prefix():
    assert video_key("123") == "trends/videos/123.mp4"
