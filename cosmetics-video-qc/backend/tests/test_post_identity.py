"""RUN 2 / W7: stable external ids and media-type growth metrics.

Two bugs are pinned here:

* a re-fetched Instagram post could not be recognised because the row's id was a
  fresh uuid4 and dedup compared exact URLs;
* a photo or carousel has no view metric, so it contributed nothing to growth and
  leaderboards.

Nothing here calls Apify or a database.
"""

from __future__ import annotations

import pytest

from competitors.post_identity import (
    canonical_post_url,
    counts_for_growth,
    external_id,
    has_view_metric,
    instagram_shortcode,
)


@pytest.mark.parametrize(
    "url, expected",
    [
        ("https://www.instagram.com/p/ABC123/", "ABC123"),
        ("https://www.instagram.com/reel/XYZ789/", "XYZ789"),
        ("https://www.instagram.com/reels/XYZ789/", "XYZ789"),
        ("https://www.instagram.com/tv/TV0001/", "TV0001"),
        ("https://www.instagram.com/p/ABC123/?igsh=zzz", "ABC123"),
    ],
)
def test_the_shortcode_is_read_from_every_url_form(url, expected):
    assert instagram_shortcode({"url": url}) == expected


def test_the_item_shortcode_wins_over_the_url():
    assert instagram_shortcode({"shortCode": "FROMITEM", "url": "https://instagram.com/p/URLONE/"}) == "FROMITEM"


def test_the_external_id_is_stable_across_url_variants():
    reel = external_id("instagram", {"url": "https://www.instagram.com/reel/ABC123/"})
    reels = external_id("instagram", {"url": "https://www.instagram.com/reels/ABC123/?igsh=x"})
    assert reel == reels == "instagram:ABC123"


def test_different_posts_get_different_ids():
    a = external_id("instagram", {"url": "https://www.instagram.com/p/AAA/"})
    b = external_id("instagram", {"url": "https://www.instagram.com/p/BBB/"})
    assert a != b


def test_a_tiktok_video_id_is_extracted():
    assert external_id("tiktok", {"url": "https://www.tiktok.com/@brand/video/7412345678901234567"}) == (
        "tiktok:7412345678901234567"
    )


def test_no_usable_identifier_returns_none_rather_than_inventing_one():
    assert external_id("instagram", {}) is None
    assert external_id("instagram", {"url": ""}) is None


def test_a_url_only_post_falls_back_to_a_url_hash():
    first = external_id("facebook", {"url": "https://facebook.com/posts/1"})
    second = external_id("facebook", {"url": "https://facebook.com/posts/1?ref=x"})
    assert first == second
    assert first.startswith("facebook:url:")


def test_canonical_url_normalises_reel_variants():
    assert canonical_post_url("http://instagram.com/reels/ABC/") == "https://instagram.com/reel/ABC"
    assert canonical_post_url("https://x.com/a/?q=1#f") == "https://x.com/a"


@pytest.mark.parametrize(
    "media_type, expected",
    [("reel", 5000), ("video", 5000), ("Reel", 5000)],
)
def test_video_keeps_its_views(media_type, expected):
    assert counts_for_growth(media_type, 5000, 100, 10) == expected


@pytest.mark.parametrize("media_type", ["photo", "carousel", "post", "PHOTO"])
def test_non_video_counts_likes_plus_comments(media_type):
    assert counts_for_growth(media_type, None, 100, 10) == 110
    assert counts_for_growth(media_type, None, 5, None) == 5
    assert counts_for_growth(media_type, None, None, None) is None


def test_has_view_metric_classifies_each_type():
    assert has_view_metric("reel") is True
    assert has_view_metric("video") is True
    assert has_view_metric("photo") is False
    assert has_view_metric("carousel") is False
    assert has_view_metric(None) is True, "an unknown type keeps the old behaviour"


def test_the_instagram_normaliser_now_emits_an_external_id():
    # A source-level assertion: the normaliser must pass the id through.
    from pathlib import Path

    source = Path(__file__).resolve().parents[1] / "competitors" / "apify_client.py"
    text = source.read_text(encoding="utf-8")
    assert '"external_id": source_id' in text
    assert "external_id(\"instagram\", item)" in text
