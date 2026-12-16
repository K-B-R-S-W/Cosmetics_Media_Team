"""Instagram and Facebook trends: inputs, normalise, engagement ranking, worker. No network."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from tests.test_trends_worker import FakeDb
from trends.apify_scan import ScanPlan
from trends.normalise import normalise_facebook_item, normalise_instagram_item, should_keep
from trends.scoring import trend_score
from trends.social_scan import (
    build_facebook_input,
    build_instagram_input,
    clean_ig_keyword,
    run_social_scan,
)
from trends.worker import run_scan_job

NOW = datetime(2026, 12, 14, 12, 0, tzinfo=timezone.utc)


def _ig(code="DZc4kmLu2YN", plays=120_000, likes=4000, **extra):
    return {
        "shortCode": code,
        "reelUrl": f"https://www.instagram.com/reel/{code}/",
        "mediaType": "reel",
        "caption": "my skincare routine #skincare",
        "authorUsername": "jocelyn",
        "authorFollowers": 68_747,
        "plays": plays,
        "likes": likes,
        "comments": 39,
        "durationSeconds": 48.4,
        "postedAt": (NOW - timedelta(days=3)).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "cover": "https://scontent.cdninstagram.com/cover.jpg",
        "videoUrl": "https://scontent.cdninstagram.com/video.mp4",
        "keyword": "skincare",
        **extra,
    }


def _fb(reel_id="1485223003254149", reactions=18_467, days=200, **extra):
    return {
        "url": f"https://www.facebook.com/reel/{reel_id}/",
        "facebookUrl": "https://www.facebook.com/search/top?q=skincare%20skit",
        "caption": "POV: skincare routine at the counter",
        "authorName": "Gabi's Vintage",
        "createdAt": int((NOW - timedelta(days=days)).timestamp()),
        "durationMs": 66_966,
        "thumbnailUrl": "https://scontent.xx.fbcdn.net/t.jpg",
        "viewCount": 0,
        "reactionCount": reactions,
        "shareCount": 236,
        "commentCount": 92,
        **extra,
    }


def test_instagram_keywords_are_single_clean_words():
    assert clean_ig_keyword("#SkinCare") == "skincare"
    assert clean_ig_keyword(" grwm ") == "grwm"
    payload = build_instagram_input(["#skincare", "skincare", "GRWM"], results_per_seed=15, results_cap=60)
    assert payload == {
        "keywords": ["skincare", "grwm"],
        "maxResultsPerKeyword": 15,
        "maxResults": 60,
        "requireKeywordMatch": False,
        "includeRelatedTopics": True,
        "searchCreatorReels": True,
        "includeVideoUrl": False,
    }


def test_instagram_asks_the_actor_for_only_recent_reels():
    payload = build_instagram_input(["skincare"], results_per_seed=15, results_cap=60, window_days=30)
    assert payload["maxAgeDays"] == 30
    assert "maxAgeDays" not in build_instagram_input(["skincare"], results_per_seed=15, results_cap=60)


def test_facebook_runs_one_search_per_term_because_the_limit_covers_the_whole_run():
    plan = ScanPlan(["skincare skit", "retail worker skit", "sri lanka skincare"], 5, 120, 1.0, 0.006)
    payloads = []

    def caller(payload, meta):
        payloads.append(payload)
        meta["cost_usd"] = 0.03
        return [_fb(reel_id=f"11111111{len(payloads)}")]

    out = run_social_scan("facebook", plan, caller=caller)
    assert [p["categories"] for p in payloads] == [["skincare skit"], ["retail worker skit"], ["sri lanka skincare"]]
    assert all(p["searchType"] == "reels" and p["resultsLimit"] == 5 for p in payloads)
    assert len(out["items"]) == 3
    assert out["run_meta"]["cost_usd"] == pytest.approx(0.09)


def test_facebook_input_is_reels_search():
    assert build_facebook_input(["skincare skit"], results_per_seed=10) == {
        "categories": ["skincare skit"], "searchType": "reels", "resultsLimit": 10,
    }


def test_normalise_instagram_namespaces_and_keeps_unknown_plays_as_zero():
    row = normalise_instagram_item(_ig(), found_by="skincare", now=NOW)
    assert row["video_id"] == "instagram:DZc4kmLu2YN"
    assert row["views"] == 120_000 and row["creator_followers"] == 68_747
    hidden = normalise_instagram_item(_ig(plays=None, likes=None), found_by="grwm", now=NOW)
    assert hidden["views"] == 0 and hidden["likes"] == 0  # unknown, never invented
    assert normalise_instagram_item(_ig(code="bad!"), found_by="x", now=NOW) is None
    assert normalise_instagram_item(_ig(mediaType="image"), found_by="x", now=NOW) is None


def test_normalise_facebook_has_no_views_and_a_clean_link():
    row = normalise_facebook_item(_fb(), found_by="skincare skit", now=NOW)
    assert row["video_id"] == "facebook:1485223003254149"
    assert row["link"] == "https://www.facebook.com/reel/1485223003254149/"
    assert row["views"] == 0 and row["likes"] == 18_467 and row["shares"] == 236
    assert row["length_sec"] == 67
    assert normalise_facebook_item({"url": "https://www.facebook.com/watch/?v=1"}, found_by="x", now=NOW) is None


def test_reels_without_views_are_judged_on_engagement():
    row = normalise_facebook_item(_fb(reactions=50), found_by="x", now=NOW)
    row["shares"] = row["comments"] = 0
    assert should_keep(row, now=NOW, window_days=365, min_views=5000, min_engagement=300) == (False, "engagement")
    big = normalise_facebook_item(_fb(), found_by="x", now=NOW)
    assert should_keep(big, now=NOW, window_days=365, min_views=5000, min_engagement=300)[0] is True
    # TikTok-style call (no min_engagement) still needs views, so nothing changes there.
    assert should_keep(big, now=NOW, window_days=365, min_views=5000)[1] == "views"
    # A real, small view count is still judged on views.
    small = normalise_instagram_item(_ig(plays=1000), found_by="x", now=NOW)
    assert should_keep(small, now=NOW, window_days=30, min_views=5000, min_engagement=300)[1] == "views"


def test_trend_score_uses_engagement_when_views_are_unknown():
    row = normalise_facebook_item(_fb(), found_by="x", now=NOW)
    quiet = normalise_facebook_item(_fb(reactions=400), found_by="x", now=NOW)
    assert trend_score(row, now=NOW, window_days=365) > trend_score(quiet, now=NOW, window_days=365) > 0


def test_run_social_scan_passes_the_input_and_caps_rows():
    plan = ScanPlan(["skincare", "grwm"], 2, 3, 1.0, 0.00065)
    seen = {}

    def caller(payload, meta):
        seen["payload"] = payload
        meta["cost_usd"] = 0.01
        return [_ig(code=f"CODE{i}xyz") for i in range(5)]

    out = run_social_scan("instagram", plan, caller=caller)
    assert seen["payload"]["keywords"] == ["skincare", "grwm"]
    assert len(out["items"]) == 3 and out["run_meta"]["cost_usd"] == 0.01


def _db_with(platform, kind, term, category):
    db = FakeDb()
    db.tables["trend_seeds"].append({
        "id": 1, "term": term, "kind": kind, "is_active": True,
        "platform": platform, "category": category, "region": "global",
    })
    db.tables["trend_categories"] = [{
        "slug": category, "include_keywords": ["skincare"], "exclude_keywords": [],
        "is_active": True, "sort_order": 1,
    }]
    return db


def test_worker_runs_an_instagram_scan_end_to_end():
    db = _db_with("instagram", "instagram_search", "skincare", "skincare")
    calls = []

    def caller(payload, meta):
        calls.append(payload)
        meta["cost_usd"] = 0.0013
        return [_ig(), _ig(code="HIDDEN1abc", plays=None, likes=900)]

    result = run_scan_job(db, platform="instagram", caller=caller,
                          cover_store=lambda video_id, url: None, now=NOW)
    assert result["saved"] == 2
    assert calls[0]["keywords"] == ["skincare"]
    ids = {row["video_id"]: row for row in db.tables["trend_items"]}
    assert set(ids) == {"instagram:DZc4kmLu2YN", "instagram:HIDDEN1abc"}
    assert all(row["platform"] == "instagram" for row in ids.values())
    assert ids["instagram:HIDDEN1abc"]["views"] == 0  # hidden plays stay unknown
    assert ids["instagram:DZc4kmLu2YN"]["category"] == "skincare"


def test_worker_runs_a_facebook_scan_with_a_year_window_and_drops_the_too_old():
    db = _db_with("facebook", "facebook_search", "skincare skit", "skincare")
    old = _fb(reel_id="9999999999", days=800)
    out = run_scan_job(
        db, platform="facebook", window_days=14,
        caller=lambda payload, meta: [_fb(), old], cover_store=lambda v, u: None, now=NOW,
    )
    assert out["saved"] == 1  # 200 days old is kept (year window), 800 days is not
    row = db.tables["trend_items"][0]
    assert row["video_id"] == "facebook:1485223003254149" and row["platform"] == "facebook"
    assert row["views"] == 0 and row["trend_score"] > 0
    assert row["found_by"] == ["skincare skit"]  # read from the search URL's ?q=


def test_other_platform_seeds_are_not_scanned():
    db = FakeDb()
    db.tables["trend_seeds"].append(
        {"id": 1, "term": "skincare", "kind": "search", "is_active": True}
    )
    with pytest.raises(Exception, match="No active Trend sources"):
        run_scan_job(db, platform="instagram", caller=lambda p, m: [], now=NOW)


# ------------------------------------------------------------ shortlist save ---
from trends import social_video  # noqa: E402
from trends.social_video import download_social_video, host_allowed, media_urls  # noqa: E402
from trends.video_save import video_key  # noqa: E402
from trends.worker import save_video_job  # noqa: E402

FB_ITEM = {
    "playback_video": {
        "thumbnailImage": {"uri": "https://scontent-ord5-2.xx.fbcdn.net/thumb.jpg"},
        "videoDeliveryLegacyFields": {
            "browser_native_sd_url": "https://video-ord5-1.xx.fbcdn.net/sd.mp4",
            "browser_native_hd_url": "https://video-ord5-1.xx.fbcdn.net/hd.mp4",
        },
    },
    "topLevelReelUrl": "https://www.facebook.com/reel/1/",
}


def test_keys_are_safe_and_hosts_are_allow_listed():
    assert video_key("instagram:DZc4kmLu2YN") == "trends/videos/instagram_DZc4kmLu2YN.mp4"
    assert video_key("7709976864101633313") == "trends/videos/7709976864101633313.mp4"
    assert host_allowed("instagram", "https://scontent-dfw5-1.cdninstagram.com/v.mp4")
    assert host_allowed("facebook", "https://video-ord5-1.xx.fbcdn.net/hd.mp4")
    for bad in ("http://scontent.cdninstagram.com/v.mp4", "https://evil.example/cdninstagram.com",
                "https://cdninstagram.com.evil.example/v.mp4", "https://api.apify.com/x"):
        assert not host_allowed("instagram", bad)


def test_media_urls_prefers_hd_and_ignores_thumbnails():
    assert media_urls("facebook", [FB_ITEM]) == [
        "https://video-ord5-1.xx.fbcdn.net/hd.mp4",
        "https://video-ord5-1.xx.fbcdn.net/sd.mp4",
    ]
    ig = {"videoUrl": "https://scontent.cdninstagram.com/o1/v.mp4", "cover": "https://scontent.cdninstagram.com/c.jpg"}
    assert media_urls("instagram", [ig]) == ["https://scontent.cdninstagram.com/o1/v.mp4"]


def test_download_stores_the_first_link_that_works():
    stored = {}
    tried = []

    def fetch(platform, url):
        tried.append(url)
        return (b"x" * 10, "video/mp4") if url.endswith("sd.mp4") else None

    out = download_social_video(
        "facebook", "https://www.facebook.com/reel/1/", video_id="facebook:1",
        caller=lambda payload, meta: [FB_ITEM], fetch=fetch,
        store_bytes=lambda data, key, ctype: stored.setdefault("key", key),
    )
    assert out["ok"] and out["key"] == "trends/videos/facebook_1.mp4"
    assert tried == ["https://video-ord5-1.xx.fbcdn.net/hd.mp4", "https://video-ord5-1.xx.fbcdn.net/sd.mp4"]
    assert social_video.build_input("facebook", "u") == {"startUrls": [{"url": "u"}], "resultsLimit": 1}


def test_failed_download_reasons_never_raise():
    boom = download_social_video("instagram", "https://www.instagram.com/reel/x/", video_id="instagram:x",
                                 caller=lambda p, m: (_ for _ in ()).throw(RuntimeError("secret")))
    assert boom == {"ok": False, "reason": "actor_failed", "cost_usd": None}
    none = download_social_video("instagram", "u", video_id="instagram:x", caller=lambda p, m: [])
    assert none["reason"] == "no_item"
    nolink = download_social_video("facebook", "u", video_id="facebook:1",
                                   caller=lambda p, m: [{"text": "no video here"}], fetch=lambda p, u: None)
    assert nolink["reason"] == "no_media"


def _shortlisted_db(video_id):
    db = FakeDb()
    db.tables["trend_items"].append({"video_id": video_id, "status": "shortlisted", "video_status": "saving"})
    return db


def test_instagram_save_marks_saved_with_an_expiry(monkeypatch):
    db = _shortlisted_db("instagram:DZc4kmLu2YN")
    monkeypatch.setattr(social_video, "_fetch", lambda platform, url: (b"v" * 5, "video/mp4"))
    out = save_video_job(
        db, video_id="instagram:DZc4kmLu2YN", video_url="https://www.instagram.com/reel/DZc4kmLu2YN/",
        video_caller=lambda p, m: [{"videoUrl": "https://scontent.cdninstagram.com/o1/v.mp4"}],
        store_bytes=lambda data, key, ctype: key, now=NOW,
    )
    row = db.tables["trend_items"][0]
    assert out["ok"] and row["video_status"] == "saved"
    assert row["video_key"] == "trends/videos/instagram_DZc4kmLu2YN.mp4"
    assert row["expires_at"].startswith("2027-01-13")  # 30 days after the shortlist


def test_facebook_failure_falls_back_to_a_link_and_instagram_failure_stays_failed(monkeypatch):
    monkeypatch.setattr(social_video, "_fetch", lambda platform, url: None)
    fb = _shortlisted_db("facebook:1")
    out = save_video_job(fb, video_id="facebook:1", video_url="https://www.facebook.com/reel/1/",
                         video_caller=lambda p, m: [FB_ITEM], now=NOW)
    assert out["fallback"] == "link"
    assert fb.tables["trend_items"][0]["video_status"] == "link"
    assert fb.tables["trend_items"][0]["expires_at"] is None

    ig = _shortlisted_db("instagram:x1234")
    save_video_job(ig, video_id="instagram:x1234", video_url="https://www.instagram.com/reel/x1234/",
                   video_caller=lambda p, m: [{"videoUrl": "https://scontent.cdninstagram.com/v.mp4"}], now=NOW)
    assert ig.tables["trend_items"][0]["video_status"] == "failed"  # Retry, as TikTok


def test_youtube_is_still_never_downloaded():
    db = _shortlisted_db("youtube:abc")
    out = save_video_job(db, video_id="youtube:abc", video_url="x", now=NOW)
    assert out["skipped"] == "embed"


def test_instagram_tries_the_official_reel_scraper_when_the_search_actor_has_no_video(monkeypatch):
    import competitors.apify_client as apify_client

    seen = []

    def fake(workload, actor, payload, meta):
        seen.append((actor, payload))
        if actor == "deepmine/instagram-reels-search":
            return [{"shortCode": "X1234"}]  # a hit with no video link
        return [{"videoUrl": "https://scontent.cdninstagram.com/o1/v.mp4"}]

    monkeypatch.setattr(apify_client, "_call_actor_with_failover", fake)
    out = download_social_video(
        "instagram", "https://www.instagram.com/reel/X1234/", video_id="instagram:X1234",
        fetch=lambda platform, url: (b"v", "video/mp4"), store_bytes=lambda d, k, c: k,
    )
    assert out["ok"]
    assert [actor for actor, _ in seen] == ["deepmine/instagram-reels-search", "apify/instagram-reel-scraper"]
    assert seen[1][1] == {"username": ["https://www.instagram.com/reel/X1234/"], "resultsLimit": 1}


def test_a_facebook_reel_with_no_counts_and_no_date_is_kept():
    row = normalise_facebook_item(
        {"postId": "991", "url": "https://www.facebook.com/reel/991234567890123", "caption": "my supplement routine"},
        found_by="supplement routine",
        now=NOW,
    )
    assert row["posted_at"] is None
    kwargs = {"now": NOW, "window_days": 365, "min_views": 5000, "min_engagement": 300}
    assert should_keep(row, **kwargs, keep_unmeasured=True) == (True, "kept")
    assert should_keep(row, **kwargs) == (False, "engagement")


def test_keep_unmeasured_still_judges_a_reel_that_has_a_count_or_a_date():
    kwargs = {"now": NOW, "window_days": 365, "min_views": 5000, "min_engagement": 300, "keep_unmeasured": True}
    weak = {"views": 0, "likes": 12, "comments": 1, "shares": 0, "posted_at": None}
    assert should_keep(weak, **kwargs) == (False, "engagement")
    dated = {"views": 0, "likes": 0, "comments": 0, "shares": 0, "posted_at": NOW.isoformat()}
    assert should_keep(dated, **kwargs) == (False, "engagement")
    ad = {"is_ad": True}
    assert should_keep(ad, **kwargs) == (False, "ad")
