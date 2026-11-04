"""P4.1 A2 STEP 0b/0e — the raw_json backfill (no Apify call, ids unchanged)."""

from __future__ import annotations

from db.backfill_ad_cards import CARD_COLUMNS, counts, plan_row

RAW = {
    "adArchiveId": "1724242532471804",
    "pageId": "108165224909036",
    "pageName": "ORION XO Exclusive",
    "startDate": 1793430000,
    "endDate": 1793779200,
    "isActive": True,
    "publisherPlatform": ["FACEBOOK", "INSTAGRAM"],
    "collationCount": 2,
    "snapshot": {"body": {"text": "Glow serum"}, "ctaText": "Shop now", "displayFormat": "VIDEO"},
}

STORED = {
    "id": "row-1",
    "competitor_name": "orion xo",
    "platform": "meta",
    "ad_archive_id": "1724242532471804",
    "country_captured": "LK",
    "raw_json": RAW,
    "ad_text": None,
    "ad_format": "image",
    "cta_text": None,
    "publisher_platforms": ["facebook", "instagram"],
    "start_date": None,
    "end_date": None,
    "is_active": True,
    "reach_estimate": None,
    "spend_range": None,
    "creative_urls": [],
    "ad_detail_url": None,
    "metrics": {},
}


def test_the_plan_fills_the_card_columns_from_the_stored_item():
    update = plan_row(STORED)
    assert update is not None
    assert update["start_date"] == "2026-10-31"
    assert update["end_date"] == "2026-11-04"
    assert update["ad_text"] == "Glow serum"
    assert update["cta_text"] == "Shop now"
    assert update["ad_format"] == "video"
    assert update["publisher_platforms"] == ["facebook", "instagram"]
    assert set(update) >= set(CARD_COLUMNS)
    assert update["raw_json"] is RAW


def test_the_plan_never_changes_the_ad_id():
    broken = dict(STORED, ad_archive_id="999")
    assert plan_row(broken) is None


def test_the_backfill_is_idempotent():
    update = plan_row(STORED)
    already = {**STORED, **update}
    assert plan_row(already) is not None
    changed = {key: value for key, value in update.items() if already.get(key) != value}
    assert changed == {}, "a second run has nothing to change"


def test_counts_report_the_before_and_after_numbers():
    before = counts([STORED])
    assert before["start_date"] == 0 and before["ad_text"] == 0 and before["cta_text"] == 0
    after = counts([{**STORED, **plan_row(STORED)}])
    assert after["start_date"] == 1 and after["ad_text"] == 1 and after["cta_text"] == 1
