"""Normaliser: real actor field names, error items, slideshows, filters."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from trends.normalise import (
    is_video_item,
    language_of,
    normalise_item,
    posted_at,
    should_keep,
    video_id_of,
)

NOW = datetime(2026, 11, 30, 12, 0, tzinfo=timezone.utc)


def _item(**overrides):
    """A minimal row in the exact shape the actor's sample used."""
    base = {
        "id": "7703216349580938526",
        "text": "the girls that get it, get it #lipbalm",
        "textLanguage": "en",
        "createTime": int((NOW - timedelta(days=3)).timestamp()),
        "createTimeISO": (NOW - timedelta(days=3)).isoformat(),
        "locationCreated": "US",
        "isAd": False,
        "isSponsored": False,
        "isSlideshow": False,
        "authorMeta": {"name": "katestts0", "nickName": "Kate S TTS", "fans": 9822},
        "videoMeta": {"coverUrl": "https://cdn.example/cover.jpg", "duration": 7.245},
        "webVideoUrl": "https://www.tiktok.com/@katestts0/video/7703216349580938526",
        "playCount": 586779,
        "diggCount": 14565,
        "shareCount": 200,
        "collectCount": 657,
        "commentCount": 108,
    }
    base.update(overrides)
    return base


def test_maps_every_field_the_grid_needs():
    row = normalise_item(_item(), found_by="cosmetics shop funny", now=NOW)
    assert row is not None
    assert row["video_id"] == "7703216349580938526"
    assert row["creator_name"] == "Kate S TTS"
    assert row["creator_followers"] == 9822
    assert row["views"] == 586779
    assert row["likes"] == 14565
    assert row["shares"] == 200
    assert row["saves"] == 657
    assert row["comments"] == 108
    assert row["length_sec"] == 7.245
    assert row["language"] == "en"
    assert row["country"] == "US"
    assert row["cover_url"] == "https://cdn.example/cover.jpg"
    assert row["found_by"] == ["cosmetics shop funny"]
    assert row["is_ad"] is False


def test_error_items_are_never_videos():
    assert is_video_item({"errorCode": "POST_NOT_FOUND_OR_PRIVATE", "url": "x"}) is False
    assert normalise_item({"errorCode": "SEARCH_QUERY_NOT_FOUND"}, found_by="x", now=NOW) is None


def test_slideshow_is_not_a_reel():
    assert is_video_item(_item(isSlideshow=True)) is False


def test_video_id_falls_back_to_the_url():
    assert video_id_of({"webVideoUrl": "https://www.tiktok.com/@a/video/77123"}) == "77123"
    assert video_id_of({}) is None


def test_language_keeps_the_primary_subtag():
    assert language_of({"textLanguage": "si"}) == "si"
    assert language_of({"textLanguage": "eng-US"}) == "en"
    assert language_of({"textLanguage": "un"}) == "un"
    assert language_of({}) is None


def test_posted_at_prefers_iso_and_handles_z():
    iso = posted_at({"createTimeISO": "2026-11-29T09:13:29.000Z"})
    assert iso is not None and iso.tzinfo is not None
    epoch = posted_at({"createTime": 1795942800})
    assert epoch is not None and epoch.year >= 2026


def test_counter_garbage_becomes_zero():
    row = normalise_item(_item(playCount="n/a", diggCount=None, shareCount=-5), found_by="s", now=NOW)
    assert row["views"] == 0
    assert row["likes"] == 0
    assert row["shares"] == 0


def test_sponsored_counts_as_an_ad():
    row = normalise_item(_item(isAd=False, isSponsored=True), found_by="s", now=NOW)
    assert row["is_ad"] is True


def test_filters_drop_ads_low_views_and_old_posts():
    fresh = normalise_item(_item(), found_by="s", now=NOW)
    assert should_keep(fresh, now=NOW, window_days=14, min_views=5000)[0] is True

    ad = normalise_item(_item(isAd=True), found_by="s", now=NOW)
    assert should_keep(ad, now=NOW, window_days=14, min_views=5000) == (False, "ad")

    low = normalise_item(_item(playCount=4999), found_by="s", now=NOW)
    assert should_keep(low, now=NOW, window_days=14, min_views=5000) == (False, "views")

    old = normalise_item(
        _item(createTimeISO=(NOW - timedelta(days=15)).isoformat(), createTime=None),
        found_by="s",
        now=NOW,
    )
    assert should_keep(old, now=NOW, window_days=14, min_views=5000) == (False, "too_old")


def test_missing_date_is_excluded_not_crashed():
    row = normalise_item(_item(createTimeISO=None, createTime=None), found_by="s", now=NOW)
    assert should_keep(row, now=NOW, window_days=14, min_views=0) == (False, "no_date")


def test_found_by_is_a_list_for_the_text_array_column():
    """Regression: trend_items.found_by is TEXT[]; a bare string is rejected by
    PostgREST as a malformed array literal."""
    row = normalise_item(_item(), found_by="retail worker skit beauty", now=NOW)
    assert row["found_by"] == ["retail worker skit beauty"]
    assert isinstance(row["found_by"], list)

    empty = normalise_item(_item(), found_by="", now=NOW)
    assert empty["found_by"] == []
