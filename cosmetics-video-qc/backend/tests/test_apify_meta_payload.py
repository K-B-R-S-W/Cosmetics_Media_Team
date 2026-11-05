"""P4.1 A2 STEP 0 — the Meta payload the actor really returns.

The A1 normaliser read key names the actor never sends (start_date, page_name,
ad_creative_bodies), so dates/text/CTA/format/platforms were empty or defaulted.
These tests pin the real keys, the latest-3 rule and the NULL-safe CTA/format.
"""

from __future__ import annotations

from datetime import datetime, timezone

from competitors.ad_capture import keep_latest_ads
from competitors.apify_client import _normalize_meta_ad, ad_metrics

REAL_ITEM = {
    "adArchiveId": "1724242532471804",
    "pageId": "108165224909036",
    "pageName": "ORION XO Exclusive",
    "startDate": 1793430000,
    "endDate": 1793779200,
    "isActive": True,
    "publisherPlatform": ["FACEBOOK", "INSTAGRAM", "AUDIENCE_NETWORK", "THREADS"],
    "collationCount": 1,
    "impressionsWithIndex": {"impressionsText": None},
    "snapshot": {
        "body": {"text": "කන්ස් 2ක් ගන්න, 15% off"},
        "title": "Weekend offer",
        "ctaText": "Shop now",
        "ctaType": "SHOP_NOW",
        "displayFormat": "IMAGE",
        "images": [{"originalImageUrl": "https://scontent.example/img.jpg"}],
        "videos": [],
    },
}


def test_the_real_payload_keys_are_read():
    ad = _normalize_meta_ad(REAL_ITEM, "orion xo", country="LK")
    assert ad["ad_archive_id"] == "1724242532471804"
    assert ad["page_id"] == "108165224909036"
    assert ad["page_name"] == "ORION XO Exclusive"
    # startDate/endDate are unix seconds
    assert ad["start_date"] == datetime.fromtimestamp(1793430000, tz=timezone.utc).date().isoformat()
    assert ad["end_date"] == datetime.fromtimestamp(1793779200, tz=timezone.utc).date().isoformat()
    assert ad["is_active"] is True
    assert ad["ad_text"] == "කන්ස් 2ක් ගන්න, 15% off"
    assert ad["cta_text"] == "Shop now"
    assert ad["ad_format"] == "image"
    assert ad["publisher_platforms"] == ["facebook", "instagram", "audience_network", "threads"]
    assert ad["variants"] == 1
    assert ad["creative_urls"] == ["https://scontent.example/img.jpg"]
    assert ad["country_captured"] == "LK"


def test_a_missing_cta_and_format_stay_null_never_a_default():
    item = {"adArchiveId": "1", "pageId": "9", "pageName": "Brand", "startDate": 1793430000,
            "isActive": False, "snapshot": {"body": {"text": "no cta here"}}}
    ad = _normalize_meta_ad(item, "brand")
    assert ad["cta_text"] is None
    assert ad["ad_format"] is None
    assert ad["publisher_platforms"] == []
    assert ad["is_active"] is False


def test_impressions_are_promoted_only_when_the_text_exists():
    empty = ad_metrics({"impressionsWithIndex": {"impressionsText": None}})
    assert empty["impressions"] is None
    filled = ad_metrics({"impressionsWithIndex": {"impressionsText": "1K-5K"}})
    assert filled["impressions"] == "1K-5K"
    assert filled["likes"] is None and filled["shares"] is None


def test_latest_three_sorts_by_the_real_start_date():
    ads = [
        _normalize_meta_ad({"adArchiveId": "a", "startDate": 1793000000, "pageName": "B"}, "b"),
        _normalize_meta_ad({"adArchiveId": "b", "startDate": 1793779200, "pageName": "B"}, "b"),
        _normalize_meta_ad({"adArchiveId": "c", "startDate": 1793430000, "pageName": "B"}, "b"),
        _normalize_meta_ad({"adArchiveId": "d", "startDate": 1792600000, "pageName": "B"}, "b"),
    ]
    kept = keep_latest_ads(ads, 3)
    assert [ad["ad_archive_id"] for ad in kept] == ["b", "c", "a"]


def test_an_undated_ad_sorts_last_and_the_archive_id_breaks_ties():
    ads = [
        _normalize_meta_ad({"adArchiveId": "zzz", "pageName": "B"}, "b"),
        _normalize_meta_ad({"adArchiveId": "aaa", "startDate": 1793430000, "pageName": "B"}, "b"),
    ]
    kept = keep_latest_ads(ads, 2)
    assert [ad["ad_archive_id"] for ad in kept] == ["aaa", "zzz"]
