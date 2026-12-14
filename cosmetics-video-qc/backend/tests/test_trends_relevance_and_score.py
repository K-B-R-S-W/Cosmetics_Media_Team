"""Relevance, region tag, velocity and the blended trend score (all pure)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from trends.enrich import enrich_rows
from trends.relevance import is_low_relevance, region_tag, score_relevance
from trends.scoring import trend_score, velocity_views

NOW = datetime(2026, 12, 14, tzinfo=timezone.utc)

CATEGORIES = [
    {"slug": "skincare", "include_keywords": ["skincare", "serum", "spf"],
     "exclude_keywords": ["candle"], "is_active": True, "sort_order": 10},
    {"slug": "memes", "include_keywords": ["meme"], "exclude_keywords": [],
     "is_active": True, "sort_order": 50},
]


def test_hashtag_and_caption_keywords_match():
    out = score_relevance({"caption": "my #skincare routine with spf", "found_by": []}, CATEGORIES)
    assert out["category"] == "skincare"
    assert out["score"] == 1.0
    assert out["hits"] == ["skincare", "spf"]


def test_whole_word_only():
    out = score_relevance({"caption": "spfx studio", "found_by": []}, CATEGORIES)
    assert out["category"] is None
    assert out["score"] == 0.0


def test_exclude_keyword_demotes():
    out = score_relevance({"caption": "skincare candle haul", "found_by": []}, CATEGORIES)
    assert out["score"] == 0.15  # 0.5 * 0.3


def test_seed_bonus_needs_a_caption_hit_and_the_seed_term_never_matches_itself():
    seeds = {"funny counter": "skincare"}
    # The seed alone never makes a reel relevant: no caption hit -> score 0, no category.
    alone = score_relevance(
        {"caption": "random text", "found_by": ["Funny Counter"]}, CATEGORIES, seed_categories=seeds
    )
    assert alone["category"] is None and alone["score"] == 0
    assert is_low_relevance(alone["score"]) is True
    # A seed named like a keyword does not match itself either.
    own_term = score_relevance({"caption": "hello", "found_by": ["skincare"]}, CATEGORIES)
    assert own_term["category"] is None
    # One caption hit = 0.5; the seed's category adds 0.3 on top.
    hit = {"caption": "my skincare routine", "found_by": ["Funny Counter"]}
    assert score_relevance(hit, CATEGORIES)["score"] == 0.5
    assert score_relevance(hit, CATEGORIES, seed_categories=seeds)["score"] == 0.8
    assert score_relevance({"caption": "x", "found_by": []}, CATEGORIES)["category"] is None


def test_no_categories_means_unscored_never_low():
    out = score_relevance({"caption": "x"}, [])
    assert out == {"category": None, "score": None, "hits": []}
    assert is_low_relevance(None) is False
    assert is_low_relevance(0.1) is True
    assert is_low_relevance(0.25) is False


def test_region_tag():
    assert region_tag("LK") == "lk"
    assert region_tag("us", ["lk", "lk"]) == "lk"
    assert region_tag("US", ["lk", "global"]) == "global"
    assert region_tag(None, []) == "global"


def test_velocity_is_never_invented():
    assert velocity_views(None, 5000) is None
    assert velocity_views(0, 5000) is None
    assert velocity_views(1000, 4000) == 3000
    assert velocity_views(4000, 1000) == 0


def _row(**over):
    base = {"views": 1_000_000, "outlier": 10.0,
            "posted_at": (NOW - timedelta(days=3)).isoformat()}
    base.update(over)
    return base


def test_trend_score_rewards_velocity_and_relevance():
    flat = trend_score(_row(), now=NOW, window_days=30, relevance=1.0)
    rising = trend_score(_row(velocity_views=500_000), now=NOW, window_days=30, relevance=1.0)
    off_topic = trend_score(_row(velocity_views=500_000), now=NOW, window_days=30, relevance=0.1)
    assert 0 < flat < 1
    assert rising > flat
    assert off_topic < flat


def test_trend_score_without_velocity_uses_size_and_recency():
    fresh = trend_score(_row(), now=NOW, window_days=30)
    old = trend_score(
        _row(posted_at=(NOW - timedelta(days=29)).isoformat()), now=NOW, window_days=30
    )
    assert fresh > old


def test_enrich_rows_sets_every_field_and_velocity_from_existing():
    rows = [{"video_id": "1", "views": 9000, "caption": "skincare serum", "country": "LK",
             "found_by": ["sri lanka skincare"], "outlier": 2.0,
             "posted_at": (NOW - timedelta(days=1)).isoformat()}]
    seeds = [{"term": "sri lanka skincare", "category": "skincare", "region": "lk"}]
    out = enrich_rows(rows, platform="tiktok", categories=CATEGORIES, seeds=seeds,
                      existing={"1": {"views": 4000}}, now=NOW, window_days=30)[0]
    assert out["platform"] == "tiktok"
    assert out["category"] == "skincare"
    assert out["region_tag"] == "lk"
    assert out["velocity_views"] == 5000
    assert out["trend_score"] > 0
    assert out["relevance_hits"] == ["skincare", "serum"]
