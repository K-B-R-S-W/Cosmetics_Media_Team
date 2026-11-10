"""P6 STEP 1a/1b — brand attribution and honest counts for every organic platform.

Instagram sends -1 for hidden likes and disabled comments, and a missing field is
unknown, not zero. These tests pin the normalisers and the write path.
"""

from unittest.mock import patch

from competitors import ingest_competitor as ingest
from competitors import apify_client
from competitors.apify_client import (
    _normalize_facebook,
    _normalize_instagram,
    _normalize_tiktok,
    _normalize_youtube,
    fetch_competitor_posts,
)


def test_instagram_hidden_and_missing_counts_are_none_and_real_zero_stays_zero():
    hidden = _normalize_instagram({"likesCount": -1, "commentsCount": -1, "isVideo": True}, "Brand")
    assert hidden["likes"] is None
    assert hidden["comments"] is None
    assert hidden["views"] is None

    zero = _normalize_instagram({"likesCount": 0, "commentsCount": 0, "videoViewCount": 0}, "Brand")
    assert zero["likes"] == 0
    assert zero["comments"] == 0
    assert zero["views"] == 0

    real = _normalize_instagram({"likesCount": 940, "commentsCount": 41, "videoViewCount": 12000}, "Brand")
    assert (real["likes"], real["comments"], real["views"]) == (940, 41, 12000)


def test_facebook_counts_keep_zero_and_drop_negatives():
    post = _normalize_facebook(
        {"url": "https://facebook.com/p/1", "playCount": -1, "likesCount": None,
         "commentsCount": 0, "sharesCount": 5},
        "Brand",
    )
    assert post["views"] is None
    assert post["likes"] is None
    assert post["comments"] == 0
    assert post["shares"] == 5


def test_tiktok_counts_keep_zero_and_drop_negatives():
    post = _normalize_tiktok(
        {"stats": {"playCount": -1, "diggCount": None, "commentCount": 0, "shareCount": 7,
                   "collectCount": 0}},
        "Brand",
    )
    assert post["views"] is None
    assert post["likes"] is None
    assert post["comments"] == 0
    assert post["shares"] == 7
    assert post["saves"] == 0


def test_youtube_counts_keep_zero_and_drop_negatives():
    post = _normalize_youtube(
        {"id": "abc", "viewCount": -1, "likesCount": 0, "commentsCount": None},
        "Brand",
    )
    assert post["views"] is None
    assert post["likes"] == 0
    assert post["comments"] is None


def test_instagram_and_facebook_posts_carry_the_brand_not_the_account():
    def fake_call(_workload, _actor_id, _run_input, run_meta=None):
        return [{
            "url": "https://www.instagram.com/p/1/",
            "likesCount": 3,
            "commentsCount": 1,
        }]

    with patch("competitors.apify_client._call_actor_with_failover", side_effect=fake_call):
        posts = fetch_competitor_posts(
            "instagram", "https://www.instagram.com/hibeauty.lk", 5, competitor_name="Hi Beauty",
        )
    assert posts[0]["competitor_name"] == "Hi Beauty"

    def fake_facebook(_workload, _actor_id, _run_input, run_meta=None):
        return [{"url": "https://facebook.com/p/1", "likes": 2}]

    with patch("competitors.apify_client._call_actor_with_failover", side_effect=fake_facebook):
        posts = fetch_competitor_posts(
            "facebook", "https://facebook.com/hibeauty", 5, competitor_name="Hi Beauty",
        )
    assert posts[0]["competitor_name"] == "Hi Beauty"


def test_facebook_reels_item_uses_the_reel_url_not_the_collection_url():
    post = _normalize_facebook({
        "topLevelUrl": "https://facebook.com/collection/posts/undefined/",
        "topLevelReelUrl": "https://facebook.com/reel/4708084539515286/",
        "shareable_url": "https://www.facebook.com/reel/4708084539515286",
        "time": "2026-10-22T15:37:19.000Z",
        "playCountRounded": 1200,
    }, "Spa Ceylon")
    # P9 STEP 3c: both spellings now collapse to ONE URL, so a re-scan merges the row.
    assert post["post_url"] == "https://www.facebook.com/reel/4708084539515286/"
    assert post["posted_at"] == "2026-10-22T15:37:19.000Z"
    assert post["media_type"] == "reel"
    assert post["content_type"] is None


def test_facebook_posts_item_uses_the_post_url():
    post = _normalize_facebook({
        "url": "https://www.facebook.com/reel/1437087254743109/",
        "topLevelUrl": "https://www.facebook.com/100064392291400/posts/1567029995453395",
        "time": "2026-10-22T15:37:19.000Z",
    }, "Spa Ceylon")
    assert post["post_url"] == "https://www.facebook.com/reel/1437087254743109/"


def test_facebook_workload_reuses_the_facebook_pages_token():
    """P6 STEP 1c: the env defines APIFY_API_TOKEN_FACEBOOK_PAGES_*, not _FACEBOOK_*."""
    resolved = {
        "APIFY_API_TOKEN_FACEBOOK_1": "",
        "APIFY_API_TOKEN_FACEBOOK_2": "",
        "APIFY_API_TOKEN_FACEBOOK": "",
        "APIFY_API_TOKEN_FACEBOOK_PAGES_1": "pages-token",
        "APIFY_API_TOKEN_FACEBOOK_PAGES_2": "",
        "APIFY_API_TOKEN_FACEBOOK_PAGES": "",
    }
    with patch("competitors.apify_client.resolve_provider_values", return_value=resolved):
        assert apify_client._get_tokens("facebook") == ("pages-token", "")


class _WriteDb:
    def __init__(self):
        self.rows = []

    def table(self, _name):
        return self

    def select(self, *_args, **_kwargs):
        return self

    def in_(self, *_args, **_kwargs):
        return self

    def upsert(self, rows, **_kwargs):
        self.rows.extend(rows if isinstance(rows, list) else [rows])
        return self

    def execute(self):
        return type("R", (), {"data": []})()


class _ExistingDb(_WriteDb):
    def __init__(self, urls):
        super().__init__()
        self.urls = urls

    def execute(self):
        return type("R", (), {"data": [{"post_url": url} for url in self.urls]})()


def test_insert_posts_stores_none_for_negative_and_zero_for_real_zero():
    db = _WriteDb()
    with patch.object(ingest, "get_db", return_value=db):
        ingest._insert_posts([{
            "id": "p1",
            "platform": "instagram",
            "competitor_name": "Brand",
            "post_url": "https://instagram.com/p/1",
            "views": -1,
            "likes": 0,
            "comments": None,
            "shares": 4,
        }])
    row = db.rows[0]
    assert row["views"] is None
    assert row["likes"] == 0
    assert row["comments"] is None
    assert row["shares"] == 4


def test_insert_posts_skips_a_url_that_is_already_stored():
    db = _ExistingDb(["https://instagram.com/p/1"])
    with patch.object(ingest, "get_db", return_value=db):
        added = ingest._insert_posts([{
            "id": "new-id",
            "platform": "instagram",
            "competitor_name": "Brand",
            "post_url": "https://instagram.com/p/1",
            "likes": 5,
        }])
    assert added == 0
    assert db.rows == []
