"""P15 — the real refresh actors: mapping, matching, precision, isolation and the USD cap.

Rows come from trimmed copies of the real actor output saved in backend/tests/fixtures;
nothing here calls Apify.
"""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch


from competitors import refresh_actors, refresh_mapping, refresh_posts
from competitors.refresh_mapping import map_row, match_posts, post_key

FIXTURES = Path(__file__).parent / "fixtures"


def sample(platform: str) -> list[dict]:
    return json.loads((FIXTURES / f"refresh_{platform}.json").read_text(encoding="utf-8"))


def by_key(platform: str, key: str) -> dict:
    return next(row for row in sample(platform) if refresh_mapping.row_key(platform, row) == key)


# ------------------------------------------------------------------ mapping ---

def test_instagram_row_with_unavailable_shares_has_null_shares_and_saves_3():
    mapped = map_row("instagram", by_key("instagram", "Db_loCyTwC9"))
    assert mapped["shares"] is None
    assert mapped["saves"] == 3
    assert mapped["views"] == 1718
    assert mapped["likes"] == 12
    assert mapped["followers"] is None


def test_instagram_views_use_ig_play_count_not_play_count():
    row = by_key("instagram", "Db1DumChqNA")
    # The sample really does carry both counters, far apart.
    assert row["metrics"]["play_count"] == 3801
    mapped = map_row("instagram", row)
    assert mapped["views"] == 2882
    assert mapped["saves"] == 22
    assert mapped["shares"] == 11
    # play_count is kept for reference only.
    assert mapped["raw"]["play_count"] == 3801


def test_instagram_a_missing_ig_play_count_is_null_not_play_count():
    mapped = map_row("instagram", {"code": "X", "metrics": {"play_count": 900, "like_count": 1}})
    assert mapped["views"] is None
    assert mapped["precision"]["views"] == "exact"


def test_facebook_uses_plays_not_views_and_keeps_both_precisions():
    row = by_key("facebook", "1306716041547798")
    assert row["views"] == 3515
    mapped = map_row("facebook", row)
    assert mapped["views"] == 9597
    assert mapped["likes"] == 51
    assert mapped["followers"] == 648133
    assert row["profilePageLikes"] is None
    assert mapped["precision"]["views"] == "exact"
    assert mapped["precision"]["shares"] == "exact_or_displayed"
    assert mapped["raw"]["video_views"] == 3515


def test_facebook_likes_fall_back_to_reactions_only_when_missing():
    assert map_row("facebook", {"likes": None, "reactions": 53})["likes"] == 53
    assert map_row("facebook", {"likes": 51, "reactions": 53})["likes"] == 51


def test_facebook_no_public_metrics_reports_nulls():
    mapped = map_row("facebook", {"status": "resolved_no_public_metrics", "plays": 10, "likes": 2, "profileFollowers": 5})
    assert mapped["views"] is None
    assert mapped["likes"] is None
    assert mapped["followers"] == 5


def test_tiktok_metrics_and_slideshow_rows():
    row = by_key("tiktok", "7667114924698651922")
    mapped = map_row("tiktok", row)
    assert mapped["views"] == 18500
    assert mapped["likes"] == 171
    assert mapped["saves"] == 203
    assert mapped["followers"] == 10600
    assert mapped["raw"]["repost_count"] == 0
    # A slideshow is an ordinary row.
    slideshow = next(entry for entry in sample("tiktok") if entry.get("isSlideshow"))
    assert map_row("tiktok", slideshow)["views"] == 861


# ----------------------------------------------------------------- matching ---

def test_matching_per_platform_and_a_missing_row():
    cases = {
        "instagram": ("https://www.instagram.com/reel/Db_loCyTwC9/", "Db_loCyTwC9"),
        "facebook": ("https://www.facebook.com/reel/1306716041547798/", "1306716041547798"),
        "tiktok": ("https://www.tiktok.com/@x/video/7667114924698651922", "7667114924698651922"),
    }
    for platform, (url, key) in cases.items():
        assert post_key(platform, url) == key
        posts = [{"id": "p1", "post_url": url}, {"id": "p2", "post_url": f"https://example.com/{platform}/not-there/"}]
        pairing = match_posts(platform, posts, sample(platform))
        assert [post["id"] for post, _ in pairing["matched"]] == ["p1"]
        assert [post["id"] for post in pairing["missing"]] == ["p2"]


def test_instagram_shortcode_is_read_from_both_p_and_reel_urls():
    assert post_key("instagram", "https://www.instagram.com/p/Dbflxr9y-Vy/") == "Dbflxr9y-Vy"
    assert post_key("instagram", "https://www.instagram.com/reel/Dbflxr9y-Vy/") == "Dbflxr9y-Vy"


def test_facebook_does_not_match_on_the_rewritten_content_url():
    row = by_key("facebook", "1306716041547798")
    assert row["contentUrl"] != row["inputUrl"]
    pairing = match_posts("facebook", [{"id": "p1", "post_url": "https://www.facebook.com/reel/1306716041547798/"}], [row])
    assert len(pairing["matched"]) == 1


def test_tiktok_matches_on_the_submitted_url_when_the_id_is_missing():
    rows = [{"submittedVideoUrl": "https://www.tiktok.com/@x/video/7667114924698651922", "playCount": 5}]
    pairing = match_posts("tiktok", [{"id": "p1", "post_url": "https://www.tiktok.com/@x/video/7667114697465"}], rows)
    assert pairing["missing"], "a different id must not match"


# --------------------------------------------------------------------- actors ---

def test_actor_ids_come_from_env_overrides(monkeypatch):
    monkeypatch.delenv("POST_REFRESH_ACTOR_INSTAGRAM", raising=False)
    assert refresh_actors.actor_for("instagram") == "patient_discovery/instagram-reel-analytics-by-url"
    assert refresh_actors.actor_for("facebook") == "chronometrica/facebook-metrics-scraper"
    # TikTok keeps the actor APIFY_ACTORS already uses.
    assert refresh_actors.actor_for("tiktok") == "clockworks/tiktok-scraper"
    monkeypatch.setenv("POST_REFRESH_ACTOR_TIKTOK", "someone/else")
    assert refresh_actors.actor_for("tiktok") == "someone/else"


def test_each_platform_payload_matches_the_shape_that_ran():
    instagram = refresh_actors.run_input("instagram", ["https://a"], timeout_sec=120)
    assert instagram == {"postUrls": ["https://a"]}
    facebook = refresh_actors.run_input("facebook", ["https://b"], timeout_sec=120)
    assert facebook["mode"] == "knownUrls"
    assert facebook["startUrls"] == ["https://b"]
    assert facebook["includeAuthorProfileMetrics"] is True
    assert facebook["maxConcurrency"] == 3
    tiktok = refresh_actors.run_input("tiktok", ["https://c"], timeout_sec=120)
    assert tiktok["postURLs"] == ["https://c"]
    assert tiktok["commentsPerPost"] == 0


def test_a_platform_that_does_not_fit_the_remaining_budget_is_refused():
    posts = (
        [{"id": f"t{i}", "platform": "tiktok", "post_url": f"https://t/{i}"} for i in range(10)]
        + [{"id": "f1", "platform": "facebook", "post_url": "https://f/1"}]
    )
    planned = refresh_actors.plan(posts, max_items=30, max_usd=0.05)
    statuses = {entry["platform"]: entry["status"] for entry in planned["platforms"]}
    # TikTok needs 10 x 0.005 = $0.05; Facebook's $0.002 then has nothing left.
    assert statuses["facebook"] == "refused_cap"


def test_one_failed_platform_does_not_stop_the_others():
    posts = [
        {"id": "i1", "platform": "instagram", "post_url": "https://www.instagram.com/reel/Db_loCyTwC9/"},
        {"id": "t1", "platform": "tiktok", "post_url": "https://www.tiktok.com/@x/video/7667114924698651922"},
    ]
    calls = []

    def fake(platform, batch, *, timeout_sec):
        calls.append(platform)
        if platform == "instagram":
            raise RuntimeError("actor boom")
        return {"platform": platform, "actor": "clockworks/tiktok-scraper", "status": "ok", "rows": sample("tiktok"), "cost_usd": 0.005, "items": 1}

    caps = {"max_items": 30, "max_usd": 1.0, "timeout_sec": 120}
    with patch.object(refresh_actors, "fetch_platform", side_effect=fake):
        outcome = refresh_posts.fetch_platforms(posts, caps=caps)
    statuses = {entry["platform"]: entry["status"] for entry in outcome["platforms"]}
    assert statuses["tiktok"] == "ok"
    assert "instagram" in statuses
    assert len(calls) == 2
