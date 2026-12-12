"""Social Report data: every number is computed from rows, gaps stay gaps."""

from __future__ import annotations

import pytest

from export import social_report_data as srd
from tests import social_report_fixtures as fx


def build(**overrides):
    return srd.build_report_data(month=fx.MONTH, **fx.inputs(**overrides))


def test_only_own_accounts_are_counted():
    data = build()
    ig_ids = {p["id"] for p in data["platforms"]["instagram"]["top_posts"]}
    assert "rival-1" not in ig_ids
    assert data["platforms"]["instagram"]["stats"]["total_views"] < 9_000_000


def test_follower_gain_matches_the_rows():
    snaps = fx.snapshots(platforms=("facebook",))
    first = next(s for s in snaps if s["captured_at"].startswith("2026-10-28"))
    last = [s for s in snaps if s["captured_at"] >= "2026-11-30"][-1]
    f = build(snapshots=snaps)["platforms"]["facebook"]["followers"]
    assert f["start"] == first["followers"]
    assert f["end"] == last["followers"]
    assert f["gain"] == last["followers"] - first["followers"]
    assert f["start_basis"] == "previous_reading"
    assert f["gain_pct"] == pytest.approx(f["gain"] / f["start"] * 100)


def test_a_platform_with_no_readings_has_no_gain_never_zero():
    snaps = [s for s in fx.snapshots() if s["platform"] != "tiktok"]
    block = build(snapshots=snaps)["platforms"]["tiktok"]
    assert block["followers"] is None
    cross = {r["platform"]: r for r in build(snapshots=snaps)["cross_platform"]["rows"]}
    assert cross["tiktok"]["gain"] is None and cross["tiktok"]["audience"] is None


def test_a_single_reading_is_not_a_change():
    one = [{"competitor_id": "c-fb", "platform": "facebook", "captured_at": "2026-11-10T04:00:00+00:00",
            "followers": 1000}]
    assert build(snapshots=one)["platforms"]["facebook"]["followers"] is None


def test_without_an_earlier_reading_the_first_reading_in_month_is_the_start_and_says_so():
    rows = [s for s in fx.snapshots(platforms=("facebook",)) if not s["captured_at"].startswith("2026-10")]
    f = build(snapshots=rows)["platforms"]["facebook"]["followers"]
    assert f["start_basis"] == "first_reading_in_month"


def test_day_gap_is_not_filled_in():
    f = build()["platforms"]["youtube"]["followers"]
    days = [d for d, _ in f["series"]]
    assert "2026-11-09" not in days and "2026-11-10" not in days and "2026-11-11" not in days


def test_sri_lanka_month_boundary():
    # 2026-11-30 20:00 UTC is 1 Dec 01:30 in Sri Lanka: belongs to December, not November.
    rows = [
        {"competitor_id": "c-fb", "platform": "facebook", "captured_at": "2026-10-31T04:00:00+00:00", "followers": 100},
        {"competitor_id": "c-fb", "platform": "facebook", "captured_at": "2026-11-15T04:00:00+00:00", "followers": 110},
        {"competitor_id": "c-fb", "platform": "facebook", "captured_at": "2026-11-30T20:00:00+00:00", "followers": 999},
    ]
    f = build(snapshots=rows)["platforms"]["facebook"]["followers"]
    assert f["end"] == 110


def test_posts_outside_the_month_are_excluded_but_previous_month_feeds_the_comparison():
    data = build()
    ig = data["platforms"]["instagram"]
    assert all(p["posted_on"].startswith("2026-11") for p in ig["top_posts"])
    assert ig["previous_stats"]["posts"] == 6
    assert ig["posts_change_pct"] == pytest.approx((20 - 6) / 6 * 100)


def test_zero_views_are_unknown_not_zero():
    m = srd.post_metrics({"media_type": "reel", "views": 0, "likes": 10, "comments": 1, "shares": 0, "saves": 0})
    assert m["views"] is None and m["rate"] is None and m["reach"] is None


def test_images_use_likes_plus_comments_for_reach():
    m = srd.post_metrics({"media_type": "photo", "views": 0, "likes": 10, "comments": 5})
    assert m["reach"] == 15 and m["rate"] is None and m["non_video"]


def test_top_posts_are_ranked_by_score_and_capped_at_ten():
    for block in build()["platforms"].values():
        top = block["top_posts"]
        assert len(top) <= srd.TOP_N
        scores = [p["score"] for p in top]
        assert scores == sorted(scores, reverse=True)
        assert [p["rank"] for p in top] == list(range(1, len(top) + 1))


def test_scores_are_bounded_and_compare_like_with_like():
    posts = [
        {"raw": {}, "platform": "facebook", "m": srd.post_metrics(
            {"media_type": "reel", "views": v, "likes": 10, "comments": 1, "shares": 1})}
        for v in (1000, 2000, 3000)
    ] + [
        {"raw": {}, "platform": "facebook", "m": srd.post_metrics(
            {"media_type": "photo", "views": 0, "likes": 50, "comments": 5})}
    ]
    srd.score_posts(posts)
    assert all(0 <= p["score"] <= 100 for p in posts)
    assert posts[2]["score"] > posts[0]["score"]


def test_a_metric_the_platform_never_reports_is_left_out_not_zeroed():
    posts = [
        {"raw": {}, "platform": "youtube", "m": srd.post_metrics(
            {"media_type": "video", "views": v, "likes": 10 * v // 1000, "comments": 1, "shares": 0, "saves": 0})}
        for v in (1000, 5000)
    ]
    srd.score_posts(posts)
    assert "saves" not in posts[0]["score_inputs"] and "shares" not in posts[0]["score_inputs"]
    assert posts[1]["score"] > posts[0]["score"]


def test_underperformers_need_enough_posts_and_never_repeat_the_top():
    data = build()
    for block in data["platforms"].values():
        if not block.get("tracked"):
            continue
        top_ids = {p["id"] for p in block["top_posts"]}
        assert not top_ids & {p["id"] for p in block["underperformers"]}
        if block["ranked_posts"] < srd.MIN_POSTS_FOR_UNDERPERFORMERS:
            assert block["underperformers"] == []


def test_patterns_withheld_when_too_few_posts():
    few = [p for p in fx.posts() if p["platform"] == "youtube"][:3]
    assert build(posts=few)["patterns"]["available"] is False


def test_untracked_platform_is_marked_not_invented():
    own = [c for c in fx.OWN if c["platform"] != "tiktok"]
    block = build(competitors=own, posts=[p for p in fx.posts() if p["platform"] != "tiktok"])["platforms"]["tiktok"]
    assert block["tracked"] is False


def test_targets_use_the_month_end_audience():
    t = build()["targets"][0]
    assert t["platform"] == "instagram" and t["target"] == 65_000
    assert t["actual"] == build()["platforms"]["instagram"]["followers"]["end"]
    assert t["pct_of_target"] == pytest.approx(t["actual"] / 65_000 * 100)


def test_imported_metrics_only_for_the_month_and_never_converted():
    other = fx.inputs()["manual_metrics"] + [
        {"platform": "instagram", "account": "Cosmetics.lk", "metric": "reach",
         "period_start": "2026-10-01", "value": 5}]
    rows = build(manual_metrics=other)["imported_metrics"]
    assert [r["value"] for r in rows] == [410_000]


def test_invalid_month_is_rejected():
    with pytest.raises(ValueError):
        srd.build_report_data(month="2026-13", **fx.inputs())


def test_empty_database_builds_an_honest_empty_report():
    data = srd.build_report_data(month=fx.MONTH, competitors=[], snapshots=[], posts=[])
    assert data["total_posts"] == 0
    assert all(not b.get("tracked") for b in data["platforms"].values())
