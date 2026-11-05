"""P4.1 A2 STEP 2/3 — the progress facts and the ranking (pure code, no LLM)."""

from __future__ import annotations

from datetime import datetime, timezone

from competitors.progress import (
    BASELINE_MESSAGE,
    build_facts,
    days_running,
    facts_hash,
    rank_competitors,
)

NOW = datetime(2026, 11, 10, tzinfo=timezone.utc)


def _profile(capture, platform, followers, day):
    return {
        "competitor_id": f"row-{platform}",
        "platform": platform,
        "capture_id": capture,
        "captured_at": f"2026-11-{day:02d}T10:00:00+00:00",
        "followers": followers,
        "following": 10,
        "posts_count": 100,
        "likes_total": None,
    }


def _ad_row(ad_id, start, end=None, active=True, metrics=None):
    return {
        "id": ad_id,
        "ad_archive_id": ad_id,
        "start_date": start,
        "end_date": end,
        "is_active": active,
        "publisher_platforms": ["facebook", "instagram"],
        "ad_format": "image",
        "cta_text": "Shop now",
        "ad_text": "Glow serum",
        "metrics": metrics or {},
    }


def _snapshot(ad_id, capture, active=True, metrics=None, ads_per_competitor=None):
    row = {"ad_id": ad_id, "capture_id": capture, "captured_at": "2026-11-10",
           "is_active": active, "metrics": metrics or {}}
    if ads_per_competitor is not None:
        row["ads_per_competitor"] = ads_per_competitor
    return row


COMPETITOR = {"competitor_id": "c1", "name": "Spa Ceylon", "platform_rows": []}


def test_a_single_capture_is_a_baseline_and_claims_no_progress():
    profiles = [_profile("cap1", "instagram", 1000, 4)]
    facts = build_facts([COMPETITOR], profiles, [], {}, now=NOW)
    row = facts["competitors"][0]
    assert facts["history_state"] == "baseline"
    assert row["history_state"] == "baseline"
    assert row["history_note"] == BASELINE_MESSAGE
    assert row["followers"]["instagram"]["change_previous"] is None


def test_follower_deltas_are_null_safe():
    profiles = [
        _profile("cap1", "instagram", 1000, 4),
        _profile("cap2", "instagram", None, 5),
        _profile("cap3", "instagram", 1100, 6),
    ]
    facts = build_facts([COMPETITOR], profiles, [], {}, now=NOW)
    data = facts["competitors"][0]["followers"]["instagram"]
    assert data["latest"] == 1100
    assert data["previous"] is None, "the previous capture had no number"
    assert data["change_previous"] is None, "a NULL side means a NULL delta, never 0"
    assert data["first"] == 1000
    assert data["change_first"] == {"absolute": 100, "percent": 10.0}
    assert facts["history_state"] == "comparison"


def test_new_rotated_out_and_stopped_ads():
    ads = {
        "a1": _ad_row("a1", "2026-10-01"),
        "a2": _ad_row("a2", "2026-10-05"),
        "a3": _ad_row("a3", "2026-10-09", end="2026-11-01"),
        "a4": _ad_row("a4", "2026-11-08"),
    }
    profiles = [_profile("cap1", "instagram", 10, 4), _profile("cap2", "instagram", 12, 9)]
    snapshots = [
        _snapshot("a1", "cap1"), _snapshot("a2", "cap1"), _snapshot("a3", "cap1"),
        _snapshot("a2", "cap2"), _snapshot("a3", "cap2"), _snapshot("a4", "cap2"),
    ]
    facts = build_facts([COMPETITOR], profiles, snapshots, ads, now=NOW)
    row = facts["competitors"][0]
    assert row["ads"]["new"] == ["a4"]
    assert row["ads"]["rotated_out"] == ["a1"], "an ad that left the latest three is rotated out"
    assert row["ads"]["stopped"] == ["a3"], "the end date has passed"
    assert row["ads"]["active"] == 2


def test_days_running_uses_the_end_date_or_today():
    assert days_running("2026-11-01", "2026-11-05", now=NOW) == 4
    assert days_running("2026-11-01", None, now=NOW) == 9
    assert days_running(None, None, now=NOW) is None


def test_a_lower_limit_never_invents_a_rotation():
    """P4.1 A2 follow-up: 3 ads kept, then the same run with N=2 must not rotate one out."""
    ads = {
        "a1": _ad_row("a1", "2026-10-01"),
        "a2": _ad_row("a2", "2026-10-05"),
        "a3": _ad_row("a3", "2026-10-09"),
    }
    profiles = [_profile("cap1", "instagram", 10, 4), _profile("cap2", "instagram", 10, 9)]
    snapshots = [
        _snapshot("a1", "cap1", ads_per_competitor=3),
        _snapshot("a2", "cap1", ads_per_competitor=3),
        _snapshot("a3", "cap1", ads_per_competitor=3),
        _snapshot("a2", "cap2", ads_per_competitor=2),
        _snapshot("a3", "cap2", ads_per_competitor=2),
    ]
    facts = build_facts([COMPETITOR], profiles, snapshots, ads, now=NOW)
    row = facts["competitors"][0]["ads"]
    assert row["kept"] == 2
    assert row["new"] == []
    assert row["rotated_out"] == [], "a1 was outside the new limit, it did not rotate out"
    assert row["ads_per_competitor"] == 2
    assert row["previous_ads_per_competitor"] == 3


def test_a_lower_limit_still_reports_a_real_rotation():
    """The cap is min(previous N, current N), so a real rotation is still visible."""
    ads = {
        "a1": _ad_row("a1", "2026-10-01"),
        "a2": _ad_row("a2", "2026-10-05"),
        "a3": _ad_row("a3", "2026-10-09"),
    }
    profiles = [_profile("cap1", "instagram", 10, 4), _profile("cap2", "instagram", 10, 9)]
    snapshots = [
        _snapshot("a1", "cap1", ads_per_competitor=3),
        _snapshot("a2", "cap1", ads_per_competitor=3),
        _snapshot("a3", "cap1", ads_per_competitor=3),
        # The same two newest ads came back: nothing rotated out.
        _snapshot("a2", "cap2", ads_per_competitor=3),
        _snapshot("a3", "cap2", ads_per_competitor=3),
    ]
    facts = build_facts([COMPETITOR], profiles, snapshots, ads, now=NOW)
    assert facts["competitors"][0]["ads"]["rotated_out"] == ["a1"], "same N, so a1 really went"

    snapshots[-2:] = [
        _snapshot("a2", "cap2", ads_per_competitor=2),
        _snapshot("a4", "cap2", ads_per_competitor=2),
    ]
    ads["a4"] = _ad_row("a4", "2026-11-08")
    facts = build_facts([COMPETITOR], profiles, snapshots, ads, now=NOW)
    row = facts["competitors"][0]["ads"]
    assert row["new"] == ["a4"]
    # At N=2 the previous scope was its two newest ads (a3, a2); a3 is gone, so it
    # really rotated out. a1 was never in scope at N=2 and is not reported.
    assert row["rotated_out"] == ["a3"]
    assert "a1" not in row["rotated_out"]


def test_a_higher_limit_keeps_the_previous_set_intact():
    """P4.1 A2 follow-up: 2 ads kept, then N=5 finds three more - nothing rotated out."""
    ads = {f"a{index}": _ad_row(f"a{index}", f"2026-10-{index:02d}") for index in range(1, 6)}
    profiles = [_profile("cap1", "instagram", 10, 4), _profile("cap2", "instagram", 10, 9)]
    snapshots = [
        _snapshot("a4", "cap1", ads_per_competitor=2),
        _snapshot("a5", "cap1", ads_per_competitor=2),
        _snapshot("a1", "cap2", ads_per_competitor=5),
        _snapshot("a2", "cap2", ads_per_competitor=5),
        _snapshot("a3", "cap2", ads_per_competitor=5),
        _snapshot("a4", "cap2", ads_per_competitor=5),
        _snapshot("a5", "cap2", ads_per_competitor=5),
    ]
    facts = build_facts([COMPETITOR], profiles, snapshots, ads, now=NOW)
    row = facts["competitors"][0]["ads"]
    assert row["kept"] == 5
    assert row["new"] == ["a1", "a2", "a3"]
    assert row["rotated_out"] == []
    assert row["ads_per_competitor"] == 5
    assert row["previous_ads_per_competitor"] == 2


def test_an_older_capture_without_a_recorded_limit_still_compares():
    ads = {"a1": _ad_row("a1", "2026-10-01"), "a2": _ad_row("a2", "2026-10-05")}
    profiles = [_profile("cap1", "instagram", 10, 4), _profile("cap2", "instagram", 10, 9)]
    snapshots = [
        _snapshot("a1", "cap1"),  # predates the ads_per_competitor column
        _snapshot("a2", "cap2", ads_per_competitor=2),
    ]
    facts = build_facts([COMPETITOR], profiles, snapshots, ads, now=NOW)
    row = facts["competitors"][0]["ads"]
    assert row["previous_ads_per_competitor"] is None
    assert row["rotated_out"] == ["a1"], "no recorded limit means the whole set is compared"


def test_a_numeric_metric_delta_is_computed_when_both_sides_have_it():
    ads = {"a1": _ad_row("a1", "2026-10-01")}
    profiles = [_profile("cap1", "instagram", 10, 4), _profile("cap2", "instagram", 12, 9)]
    snapshots = [
        _snapshot("a1", "cap1", metrics={"likes": 10, "shares": None}),
        _snapshot("a1", "cap2", metrics={"likes": 25, "shares": 4}),
    ]
    facts = build_facts([COMPETITOR], profiles, snapshots, ads, now=NOW)
    deltas = facts["competitors"][0]["metric_deltas"]
    assert deltas["likes"] == {"latest": 25.0, "previous": 10.0, "ads": 1, "delta": 15.0}
    assert "shares" not in deltas, "a metric missing on one side is not a delta"


def test_ranking_averages_the_metrics_with_data_and_excludes_the_rest():
    facts = {
        "competitors": [
            {"competitor_id": "c1", "name": "A", "followers_growth_pct": 10.0,
             "ads": {"active": 3, "new": ["x"], "avg_days_running_active": 5.0}},
            {"competitor_id": "c2", "name": "B", "followers_growth_pct": None,
             "ads": {"active": 3, "new": [], "avg_days_running_active": 9.0}},
            {"competitor_id": "c3", "name": "C", "followers_growth_pct": 2.0,
             "ads": {"active": None, "new": [], "avg_days_running_active": None}},
        ]
    }
    ranking = rank_competitors(facts)
    rows = {row["competitor_id"]: row for row in ranking["rows"]}
    # A: growth 1, active 1 (tie with B), new 1, avg days 2 -> (1+1+1+2)/4 = 1.25
    assert rows["c1"]["average_rank"] == 1.25
    # B: no growth data -> excluded from that metric: (1+2+1)/3
    assert rows["c2"]["metrics_ranked"] == 3
    assert rows["c2"]["ranks"]["followers_growth_pct"] is None
    assert rows["c1"]["rank"] == 1
    assert rows["c2"]["rank"] == 2
    assert rows["c3"]["rank"] == 3
    assert ranking["unranked"] == []


def test_rank_movement_versus_the_previous_report():
    facts = {"competitors": [
        {"competitor_id": "c1", "name": "A", "followers_growth_pct": 1.0,
         "ads": {"active": 1, "new": [], "avg_days_running_active": 1.0}},
        {"competitor_id": "c2", "name": "B", "followers_growth_pct": 9.0,
         "ads": {"active": 5, "new": [], "avg_days_running_active": 9.0}},
    ]}
    previous = {"ranking": {"rows": [
        {"competitor_id": "c1", "rank": 1}, {"competitor_id": "c2", "rank": 2},
    ]}}
    ranking = rank_competitors(facts, previous)
    rows = {row["competitor_id"]: row for row in ranking["rows"]}
    assert rows["c1"]["movement_label"] == "down"
    assert rows["c2"]["movement_label"] == "up"
    assert rows["c2"]["movement"] == 1


def test_the_facts_hash_is_stable_and_ignores_the_timestamp():
    facts = build_facts([COMPETITOR], [_profile("cap1", "instagram", 10, 4)], [], {}, now=NOW)
    first = facts_hash(facts)
    facts["generated_at"] = "2030-01-01T00:00:00+00:00"
    assert facts_hash(facts) == first

