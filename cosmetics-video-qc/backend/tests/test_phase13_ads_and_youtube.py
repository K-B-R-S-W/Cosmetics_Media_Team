"""
tests/test_phase13_ads_and_youtube.py — Phase 13 Verification Suite

Tests:
  1. YouTube normalization, duration extraction, and dynamic Shorts detection
  2. Data API ISO8601 duration parser and 3-point parity
  3. Meta Ad Library and TikTok Creative Center ad normalization (strict nullable estimate policy)
  4. 12-Account Apify pool manager, targeted dotenv parser, and automatic 429 failover
  5. Competitor Ads database ingestion
"""

from unittest.mock import MagicMock, patch

from competitors.apify_client import (
    _parse_duration_to_seconds,
    _normalize_youtube,
    _normalize_meta_ad,
    _normalize_tiktok_ad,
    _parse_env_file,
    _get_tokens,
    _call_actor_with_failover,
)
from scrapers.youtube.api import _parse_iso8601_duration, _normalize as _normalize_data_api_yt


# --------------------------------------------------------------------------
# 1. YouTube Normalization & Shorts Derivation Tests
# --------------------------------------------------------------------------

def test_duration_parsing_formats():
    assert _parse_duration_to_seconds(45) == 45
    assert _parse_duration_to_seconds(90.5) == 90
    assert _parse_duration_to_seconds("180") == 180
    assert _parse_duration_to_seconds("01:30") == 90
    assert _parse_duration_to_seconds("00:02:15") == 135
    assert _parse_duration_to_seconds("PT1M30S") == 90
    assert _parse_duration_to_seconds("PT45S") == 45
    assert _parse_duration_to_seconds("PT1H2M3S") == 3723
    assert _parse_duration_to_seconds(None) is None
    assert _parse_duration_to_seconds("") is None


def test_youtube_normalization_and_shorts_cutoff():
    raw_short = {
        "id": "abc123short",
        "url": "https://www.youtube.com/shorts/abc123short",
        "title": "Quick Vitamin C Glow Routine",
        "description": "Daily glowing skin tips #vitaminc #skincare",
        "duration": 42,
        "viewCount": 50000,
        "likesCount": 2500,
        "commentsCount": 110,
        "publishedAt": "2026-09-15T12:00:00Z",
        "tags": ["vitaminc", "skincare"],
    }
    norm_short = _normalize_youtube(raw_short, competitor_name="Competitor YT")
    assert norm_short["platform"] == "youtube"
    assert norm_short["duration_seconds"] == 42
    assert norm_short["views"] == 50000
    assert norm_short["likes"] == 2500
    assert norm_short["comments"] == 110
    # Derive is_short dynamically
    is_short = bool(norm_short["duration_seconds"] and norm_short["duration_seconds"] <= 180)
    assert is_short is True

    raw_long = {
        "id": "xyz789long",
        "url": "https://www.youtube.com/watch?v=xyz789long",
        "title": "Full Evening Skincare Routine Tutorial",
        "description": "In-depth guide to repairing skin barrier",
        "duration": "08:30",
        "views": 12000,
        "likes": 800,
        "comments": 45,
        "uploadDate": "2026-09-10T10:00:00Z",
    }
    norm_long = _normalize_youtube(raw_long, competitor_name="Competitor YT")
    assert norm_long["duration_seconds"] == 510
    is_short_long = bool(norm_long["duration_seconds"] and norm_long["duration_seconds"] <= 180)
    assert is_short_long is False


# --------------------------------------------------------------------------
# 2. Data API Fallback Duration Parity Tests
# --------------------------------------------------------------------------

def test_data_api_duration_parity():
    assert _parse_iso8601_duration("PT1M30S") == 90
    assert _parse_iso8601_duration("PT55S") == 55
    assert _parse_iso8601_duration("PT2H10M") == 7800
    assert _parse_iso8601_duration(None) is None

    sample_merged = {
        "id": {"videoId": "vid_test_123"},
        "snippet": {
            "title": "Data API Video",
            "description": "Testing Data API normalization",
            "publishedAt": "2026-09-12T08:00:00Z",
            "tags": ["beauty", "cosmetics"],
        },
        "statistics": {
            "viewCount": "20000",
            "likeCount": "1500",
            "commentCount": "50",
        },
        "duration_seconds": 65,
    }
    res = _normalize_data_api_yt(sample_merged, "channel", "UCtest123")
    assert res["duration_seconds"] == 65
    assert res["views"] == 20000
    assert res["likes"] == 1500


# --------------------------------------------------------------------------
# 3. Ad Normalization & Nullable Estimate Policy Tests
# --------------------------------------------------------------------------

def test_meta_ad_normalization_nullable_spend_reach():
    raw_meta_ad = {
        "adArchiveID": "123456789012345",
        "ad_creative_bodies": ["Get glowing skin with our new Brightening Serum! Shop now at cosmetics.lk."],
        "ad_creative_link_caption": "SHOP_NOW",
        "publisher_platforms": ["facebook", "instagram"],
        "is_active": True,
        "ad_delivery_start_time": "2026-09-01T00:00:00Z",
        "video_hd_url": "https://video.xx.fbcdn.net/v/t42/test.mp4",
        "ad_snapshot_url": "https://www.facebook.com/ads/library/?id=123456789012345",
        "reachEstimate": None,
        "spend": None,
    }
    norm = _normalize_meta_ad(raw_meta_ad, competitor_name="Brand A")
    assert norm["platform"] == "meta"
    assert norm["source"] == "meta_ad_library"
    assert norm["ad_archive_id"] == "123456789012345"
    assert norm["ad_format"] == "video"
    assert norm["cta_text"] == "SHOP_NOW"
    assert "instagram" in norm["publisher_platforms"]
    assert norm["is_active"] is True
    assert norm["reach_estimate"] is None
    assert norm["spend_range"] is None
    assert norm["budget_tier"] is None
    assert len(norm["creative_urls"]) > 0


def test_tiktok_ad_normalization_creative_center():
    raw_tt_ad = {
        "ad_id": "tt_ad_998877",
        "source": "creative_center",
        "ad_title": "Viral Matte Lipstick Longwear",
        "landing_page_url_title": "Order Now",
        "budgetRange": "HIGH",
        "impressions": "100K-500K",
        "spend": "",
        "video_url": "https://v16.tiktokcdn.com/test_ad.mp4",
        "first_shown_date": "2026-09-05",
        "is_active": True,
    }
    norm = _normalize_tiktok_ad(raw_tt_ad, competitor_name="Brand B")
    assert norm["platform"] == "tiktok"
    assert norm["source"] == "tiktok_creative_center"
    assert norm["budget_tier"] == "HIGH"
    assert norm["reach_estimate"] == "100K-500K"
    assert norm["cta_text"] == "Order Now"
    assert norm["spend_range"] is None


# --------------------------------------------------------------------------
# 4. 12-Account Apify Pool Manager & Targeted Dotenv Parsing Tests
# --------------------------------------------------------------------------

def test_targeted_env_parsing(tmp_path):
    mock_env_file = tmp_path / ".env"
    mock_env_file.write_text(
        "APIFY_API_TOKEN_INSTAGRAM_1=token_ig_1\n"
        "APIFY_API_TOKEN_INSTAGRAM_2=token_ig_2\n"
        "APIFY_API_TOKEN_META_ADS_1=token_meta_1\n"
        "# Comment line\n"
        "SUPABASE_URL=https://mock.supabase.co\n",
        encoding="utf-8"
    )

    parsed = _parse_env_file(mock_env_file)
    assert parsed.get("APIFY_API_TOKEN_INSTAGRAM_1") == "token_ig_1"
    assert parsed.get("APIFY_API_TOKEN_INSTAGRAM_2") == "token_ig_2"
    assert parsed.get("APIFY_API_TOKEN_META_ADS_1") == "token_meta_1"
    assert parsed.get("SUPABASE_URL") == "https://mock.supabase.co"


def test_get_tokens_safe_fallback(tmp_path, monkeypatch):
    from config.provider_settings import clear_provider_settings_cache

    clear_provider_settings_cache()
    monkeypatch.delenv("APIFY_API_TOKEN_META_ADS_1", raising=False)
    monkeypatch.delenv("APIFY_API_TOKEN_META_ADS_2", raising=False)
    monkeypatch.delenv("APIFY_API_TOKEN_META_ADS", raising=False)
    with patch("competitors.apify_client._env_file", tmp_path / "non_existent.env"), \
         patch("db.client.get_db", side_effect=Exception("no db")):
        slot1, slot2 = _get_tokens("meta_ads")
        assert slot1 == ""
        assert slot2 == ""


def test_get_tokens_reads_all_apify_slots_from_one_database_snapshot(monkeypatch):
    from config.provider_settings import clear_provider_settings_cache

    for key in (
        "APIFY_API_TOKEN_META_ADS_1", "APIFY_API_TOKEN_META_ADS_2", "APIFY_API_TOKEN_META_ADS",
    ):
        monkeypatch.delenv(key, raising=False)
    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.maybe_single.return_value.execute.return_value.data = {
        "value": {
            "APIFY_API_TOKEN_META_ADS_1": "slot-one",
            "APIFY_API_TOKEN_META_ADS_2": "slot-two",
        }
    }
    clear_provider_settings_cache()
    with patch("db.client.get_db", return_value=db) as get_db:
        assert _get_tokens("meta_ads") == ("slot-one", "slot-two")
    get_db.assert_called_once_with()


def test_call_actor_with_failover_on_429():
    mock_client_slot1 = MagicMock()
    mock_actor_slot1 = MagicMock()
    mock_client_slot1.actor.return_value = mock_actor_slot1

    # Slot 1 simulates a 429 Rate Limit error
    error_429 = Exception("Rate limit exceeded (HTTP 429)")
    setattr(error_429, "status_code", 429)
    mock_actor_slot1.call.side_effect = error_429

    # Slot 2 succeeds
    mock_client_slot2 = MagicMock()
    mock_actor_slot2 = MagicMock()
    mock_client_slot2.actor.return_value = mock_actor_slot2
    mock_actor_slot2.call.return_value = {"defaultDatasetId": "dataset_success"}

    mock_dataset = MagicMock()
    mock_dataset.iterate_items.return_value = [{"title": "Success Item"}]
    mock_client_slot2.dataset.return_value = mock_dataset

    def client_factory(token):
        if token == "token_slot_1":
            return mock_client_slot1
        elif token == "token_slot_2":
            return mock_client_slot2
        raise ValueError("Unknown token")

    with patch("competitors.apify_client._get_tokens", return_value=("token_slot_1", "token_slot_2")), \
         patch("competitors.apify_client._get_client_for_token", side_effect=client_factory):
        items = _call_actor_with_failover("youtube", "streamers/youtube-scraper", {"searchKeywords": "test"})
        assert len(items) == 1
        assert items[0]["title"] == "Success Item"
        assert mock_actor_slot1.call.called
        assert mock_actor_slot2.call.called


# --------------------------------------------------------------------------
# 5. Database Ingestion Test
# --------------------------------------------------------------------------

def test_ingest_competitor_ads_db():
    from competitors.ingest_competitor import _insert_ads

    mock_db = MagicMock()
    mock_table = MagicMock()
    mock_db.table.return_value = mock_table
    mock_table.upsert.return_value = mock_table
    mock_table.execute.return_value = MagicMock(data=[{"id": "ad_1"}])

    sample_ads = [
        {
            "id": "ad_1",
            "competitor_name": "Brand A",
            "platform": "meta",
            "ad_archive_id": "12345",
            "source": "meta_ad_library",
            "ad_text": "Sample Ad",
            "is_active": True,
        }
    ]

    with patch("competitors.ingest_competitor.get_db", return_value=mock_db):
        count = _insert_ads(sample_ads)
        assert count == 1
        assert mock_db.table.called
        assert mock_db.table.call_args[0][0] == "competitor_ads"
        mock_table.upsert.assert_called_once()
        records = mock_table.upsert.call_args.args[0]
        assert "id" not in records[0]
        assert "captured_at" not in records[0]
        assert mock_table.upsert.call_args.kwargs == {"on_conflict": "platform,ad_archive_id"}


def test_ingest_competitor_ads_skips_synthetic_identity_without_competitor():
    from competitors.ingest_competitor import _insert_ads

    with patch("competitors.ingest_competitor.get_db") as get_db:
        assert _insert_ads([{"platform": "meta", "ad_text": "Creative"}]) == 0
        get_db.assert_called_once()
        get_db.return_value.table.assert_not_called()
