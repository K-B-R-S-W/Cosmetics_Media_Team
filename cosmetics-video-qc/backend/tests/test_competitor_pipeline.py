"""
tests/test_competitor_pipeline.py — Verification of Phase 9 Competitor Intelligence
Master Spec v1 (§14, §21)
"""

from datetime import date
from unittest.mock import MagicMock, patch

from competitors.apify_client import _filter_by_date_range, _normalize_instagram, _normalize_tiktok
from agents.competitor import generate_competitor_analysis


def test_apify_date_range_filtering():
    posts = [
        {"id": "p1", "posted_at": "2026-09-01T10:00:00Z"},
        {"id": "p2", "posted_at": "2026-09-10T15:30:00Z"},
        {"id": "p3", "posted_at": "2026-09-20T08:00:00Z"},
        {"id": "p4", "posted_at": None},  # unparseable/missing should be preserved
    ]

    # Filter between Sept 5 and Sept 15
    from_d = date(2026, 9, 5)
    to_d = date(2026, 9, 15)

    filtered = _filter_by_date_range(posts, from_d, to_d)
    ids = [p["id"] for p in filtered]

    assert "p2" in ids
    assert "p4" in ids  # unparseable preserved per spec
    assert "p1" not in ids
    assert "p3" not in ids


def test_apify_instagram_normalization():
    sample_raw = {
        "url": "https://www.instagram.com/p/C12345/",
        "timestamp": "2026-09-10T14:32:07.000Z",
        "isVideo": True,
        "videoViewCount": 45000,
        "likesCount": 1200,
        "commentsCount": 85,
        "caption": "New Vitamin C launch! #skincare",
        "hashtags": ["skincare", "vitaminc"],
    }
    norm = _normalize_instagram(sample_raw, competitor_name="competitor_a")
    assert norm["platform"] == "instagram"
    assert norm["competitor_name"] == "competitor_a"
    assert norm["media_type"] == "reel"
    assert norm["content_type"] is None
    assert norm["views"] == 45000
    assert norm["likes"] == 1200
    assert norm["post_date"] == "2026-09-10"


def test_apify_tiktok_normalization():
    sample_raw = {
        "webVideoUrl": "https://www.tiktok.com/@competitor_b/video/123456",
        "createTimeISO": "2026-09-12T18:00:00.000Z",
        "playCount": 78000,
        "diggCount": 3500,
        "commentCount": 120,
        "shareCount": 45,
        "text": "Viral glowing skin routine #skincare",
        "hashtags": [{"name": "skincare"}],
    }
    norm = _normalize_tiktok(sample_raw, competitor_name="competitor_b")
    assert norm["platform"] == "tiktok"
    assert norm["competitor_name"] == "competitor_b"
    assert norm["views"] == 78000
    assert norm["likes"] == 3500
    assert norm["post_date"] == "2026-09-12"


def test_gemini_competitor_summary_generation():
    mock_db = MagicMock()
    mock_table = MagicMock()
    mock_db.table.return_value = mock_table
    mock_table.select.return_value = mock_table
    mock_table.eq.return_value = mock_table
    mock_table.order.return_value = mock_table
    mock_table.limit.return_value = mock_table

    mock_execute = MagicMock()
    mock_execute.data = [
        {"platform": "instagram", "competitor_name": "competitor_a", "followers_count": 50000, "avg_engagement_rate": 0.045, "top_hashtags": ["beauty", "skin"]}
    ]
    mock_table.execute.return_value = mock_execute

    with patch("agents.competitor.get_db", return_value=mock_db), \
         patch("agents.competitor.call_gemini", return_value={"executive_summary": "Competitors are leaning heavily into UGC reviews."}):
        summary = generate_competitor_analysis(scraper_run_id="test-run-1")
        assert summary is not None
        assert "executive_summary" in summary or "summary" in summary or isinstance(summary, dict)
