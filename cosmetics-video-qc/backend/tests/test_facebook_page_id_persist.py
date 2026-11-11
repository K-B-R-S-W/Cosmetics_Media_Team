"""P18 STEP 3: the Facebook page id from the page scrape is kept on the row.

Every actor call here is mocked; no network, database or media is used.
"""

from __future__ import annotations

from unittest.mock import MagicMock, patch

from competitors.ad_capture import capture_profile_for_row
from competitors.apify_client import fetch_facebook_page_info


def _competitors_updates(db):
    return [
        call.args[0]
        for call in db.table.return_value.update.call_args_list
        if call.args and isinstance(call.args[0], dict)
    ]


def test_the_page_scrape_exposes_the_page_id():
    with patch(
        "competitors.apify_client._call_actor_with_failover",
        return_value=[{"pageId": 123456789, "followers": 10, "likes": 5}],
    ):
        stats = fetch_facebook_page_info("https://www.facebook.com/example")

    assert stats["page_id"] == "123456789"
    assert stats["followers_count"] == 10
    assert stats["likes_total"] == 5


def test_a_missing_page_id_stays_none():
    with patch(
        "competitors.apify_client._call_actor_with_failover",
        return_value=[{"followers": 10}],
    ):
        stats = fetch_facebook_page_info("https://www.facebook.com/example")

    assert stats["page_id"] is None


def test_the_profile_capture_stores_the_page_id_when_none_is_stored():
    db = MagicMock()

    def fetch(platform, handle, run_meta=None):
        return {
            "followers_count": 1000,
            "following_count": None,
            "post_count": None,
            "likes_total": 200,
            "page_id": "123456789",
        }

    status = capture_profile_for_row(
        db,
        {"id": "row-1", "platform": "facebook", "handle": "https://www.facebook.com/example"},
        "cap-1",
        fetch=fetch,
    )

    assert status.snapshots == 1
    assert {"facebook_page_id": "123456789"} in _competitors_updates(db)


def test_an_existing_page_id_is_never_overwritten():
    db = MagicMock()

    def fetch(platform, handle, run_meta=None):
        return {
            "followers_count": 1000,
            "following_count": None,
            "post_count": None,
            "likes_total": 200,
            "page_id": "999",
        }

    capture_profile_for_row(
        db,
        {
            "id": "row-1",
            "platform": "facebook",
            "handle": "https://www.facebook.com/example",
            "facebook_page_id": "123456789",
        },
        "cap-1",
        fetch=fetch,
    )

    updates = _competitors_updates(db)
    assert {"facebook_page_id": "999"} not in updates
    assert all("facebook_page_id" not in update for update in updates)


def test_the_instagram_profile_never_writes_a_facebook_page_id():
    db = MagicMock()

    def fetch(platform, handle, run_meta=None):
        return {"followers_count": 1000, "page_id": "123"}

    capture_profile_for_row(
        db, {"id": "row-1", "platform": "instagram", "handle": "example"}, "cap-1", fetch=fetch,
    )

    assert all("facebook_page_id" not in update for update in _competitors_updates(db))
