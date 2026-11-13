"""V4 G1/G2 — Facebook followers and YouTube subscribers, every actor call mocked.

No Apify call, no network and no real database is used here. The tests pin the two
places where follower numbers were lost: the Facebook ad-payload fallback replacing a
real page-actor follower count, and the profile cost ceiling skipping paid calls.
"""

from __future__ import annotations

import uuid
from unittest.mock import MagicMock

import pytest

from competitors import apify_client as ac
from competitors import ad_capture
from competitors.ad_capture import (
    ProfileCostBudget,
    capture_competitor,
    capture_profile_for_row,
    capture_profiles_only,
    facebook_page_url_for,
    merge_profile_stats,
    print_profile_plan,
)


class _Query:
    def __init__(self, db, name):
        self.db = db
        self.name = name
        self.filters: list[tuple[str, object]] = []
        self._limit = None
        self.pending: dict | None = None

    def select(self, *_cols):
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def limit(self, count):
        self._limit = count
        return self

    def order(self, *_args, **_kwargs):
        return self

    def insert(self, record):
        self.pending = dict(record)
        self.db._insert(self.name, self.pending)
        return self

    def update(self, values):
        self.pending = dict(values)
        return self

    def upsert(self, records, on_conflict=None, ignore_duplicates=False):
        self.db._upsert(self.name, list(records), on_conflict)
        return self

    def execute(self):
        rows = self.db._rows(self.name)
        for column, value in self.filters:
            rows = [row for row in rows if str(row.get(column)) == str(value)]
        if self._limit is not None:
            rows = rows[: self._limit]
        return MagicMock(data=rows)


class FakeDb:
    def __init__(self, competitors):
        self.competitors = [dict(row) for row in competitors]
        self.tables: dict[str, list[dict]] = {
            "competitor_ads": [],
            "competitor_ad_snapshots": [],
            "competitor_profile_snapshots": [],
        }

    def table(self, name):
        return _Query(self, name)

    def _rows(self, name):
        return list(self.competitors) if name == "competitors" else list(self.tables.get(name, []))

    def _insert(self, name, record):
        if name == "competitors":
            self.competitors.append(record)
            return
        record.setdefault("id", str(uuid.uuid4()))
        self.tables.setdefault(name, []).append(record)

    def _upsert(self, name, records, on_conflict):
        keys = [key.strip() for key in (on_conflict or "").split(",") if key.strip()]
        for record in records:
            existing = None
            if keys:
                for row in self.tables.setdefault(name, []):
                    if all(str(row.get(key)) == str(record.get(key)) for key in keys):
                        existing = row
                        break
            if existing is None:
                record = dict(record)
                record.setdefault("id", str(uuid.uuid4()))
                self.tables.setdefault(name, []).append(record)
            else:
                existing.update(record)


def _competitor(platform="facebook", **overrides):
    row = {
        "id": f"row-{platform}",
        "name": "Spa Ceylon",
        "platform": platform,
        "handle": "https://www.facebook.com/spacelyon",
        "profile_url": "https://www.facebook.com/spacelyon",
        "facebook_page_id": "15087023444",
        "is_active": True,
        "verified_at": None,
    }
    if platform == "instagram":
        row.update(handle="https://www.instagram.com/spacelyon", profile_url="https://www.instagram.com/spacelyon")
    if platform == "youtube":
        row.update(handle="https://www.youtube.com/@spacelyon", profile_url="https://www.youtube.com/@spacelyon")
    row.update(overrides)
    return row


def _ad_payload(db, likes=20482):
    db.tables["competitor_ads"] = [{
        "id": "ad-1",
        "competitor_name": "Spa Ceylon",
        "platform": "meta",
        "raw_json": {"snapshot": {"pageLikeCount": likes}},
        "last_seen_at": "2026-11-04T00:00:00+00:00",
    }]


def _empty_ads(*_args, **_kwargs):
    return []


def test_facebook_followers_are_kept_and_ad_payload_likes_are_merged():
    db = FakeDb([_competitor()])
    _ad_payload(db)

    def fetch(platform, account, run_meta=None):
        assert platform == "facebook"
        assert account == "https://www.facebook.com/spacelyon"
        return {"followers_count": 48798, "likes_total": None, "raw_json": {"followers": 48798}}

    status = capture_profile_for_row(db, _competitor(), "cap-1", fetch=fetch)

    snapshot = db.tables["competitor_profile_snapshots"][0]
    assert snapshot["followers"] == 48798, "the page actor's follower count is not replaced by NULL"
    assert snapshot["likes_total"] == 20482, "the ad payload fills only the missing page likes"
    assert status.followers == 48798
    assert status.status == "ok"


def test_facebook_without_followers_keeps_null_reason_and_ad_payload_likes():
    db = FakeDb([_competitor()])
    _ad_payload(db, likes=17672)

    def fetch(platform, account, run_meta=None):
        return {"followers_count": None, "likes_total": None}

    status = capture_profile_for_row(db, _competitor(), "cap-1", fetch=fetch)

    snapshot = db.tables["competitor_profile_snapshots"][0]
    assert snapshot["followers"] is None, "a missing follower count is NULL, never zero"
    assert snapshot["likes_total"] == 17672, "the ad-payload page likes are still stored"
    assert status.followers is None
    assert status.status == "empty"
    assert "no follower count" in (status.message or "")
    assert "page likes" in (status.message or "")


def test_merge_never_overwrites_a_non_null_number_with_null():
    merged = merge_profile_stats(
        {"followers_count": 1000, "likes_total": None},
        {"followers_count": None, "likes_total": 500},
    )
    assert merged["followers_count"] == 1000
    assert merged["likes_total"] == 500


def test_facebook_page_url_accepts_a_slug_and_rejects_a_domain():
    assert facebook_page_url_for({"handle": "spacelyon"}) == "https://www.facebook.com/spacelyon"
    assert facebook_page_url_for({"handle": "spacelyon.lk"}) == ""
    assert facebook_page_url_for({"profile_url": "https://www.facebook.com/spacelyon"}) == (
        "https://www.facebook.com/spacelyon"
    )
    assert facebook_page_url_for({"profile_url": "https://www.facebook.com/@darshi06"}) == (
        "https://www.facebook.com/darshi06"
    )


def test_one_facebook_failure_does_not_stop_the_next_platform():
    rows = [
        _competitor(platform="facebook", id="c-1"),
        _competitor(platform="instagram", id="c-2"),
    ]
    db = FakeDb(rows)

    def fetch(platform, account, run_meta=None):
        if platform == "facebook":
            raise RuntimeError("page actor failed")
        return {"followers_count": 12345, "following_count": 200, "post_count": 900,
                "likes_total": None}

    result = capture_competitor(
        "c-1", db=db, ad_fetch=_empty_ads, profile_fetch=fetch,
    )

    assert any("facebook" in error for error in result.errors)
    facebook = next(item for item in result.profiles if item.platform == "facebook")
    instagram = next(item for item in result.profiles if item.platform == "instagram")
    assert facebook.status == "error"
    assert instagram.status == "ok"
    assert instagram.followers == 12345
    assert len(db.tables["competitor_profile_snapshots"]) == 2


def test_the_profile_cost_cap_stops_further_actor_calls():
    db = FakeDb([_competitor()])
    calls: list[str] = []

    def fetch(platform, account, run_meta=None):
        calls.append(platform)
        if run_meta is not None:
            run_meta["cost_usd"] = 0.01
        return {"followers_count": 100, "likes_total": None}

    budget = ProfileCostBudget(cap_usd=0.01, estimate_usd=0.01)
    first = capture_profile_for_row(db, _competitor(), "cap-1", fetch=fetch, budget=budget)
    second = capture_profile_for_row(
        db, _competitor(platform="instagram", id="c-2"), "cap-1", fetch=fetch, budget=budget,
    )

    assert first.status == "ok"
    assert second.status == "skipped"
    assert "cost cap" in (second.message or "")
    assert calls == ["facebook"], "the second actor call is not made once the cap is reached"
    assert budget.skipped == 1
    assert len(db.tables["competitor_profile_snapshots"]) == 1


def test_the_profile_plan_prints_names_counts_and_cap_without_calling_anything(capsys):
    rows = [_competitor(), _competitor(platform="youtube", id="c-2")]
    budget = ProfileCostBudget(cap_usd=0.25, estimate_usd=0.01)

    print_profile_plan(rows, budget=budget)

    out = capsys.readouterr().out
    assert "rows=2" in out
    assert "cap=$0.25" in out
    assert "mode=plan-only" in out
    assert "Spa Ceylon" in out
    assert "apify/facebook-pages-scraper" in out
    assert "streamers/youtube-scraper" in out
    assert budget.calls == 0, "the plan reserves nothing and starts no actor"


def test_youtube_subscribers_are_parsed_from_a_realistic_item(monkeypatch):
    item = {
        "title": "Raimu - The Spirit Within",
        "channelName": "Lofi Girl",
        "channelUrl": "https://www.youtube.com/channel/UCSJ4gkVC6NrvII8umztf0Ow",
        "numberOfSubscribers": 13100000,
        "channelTotalVideos": 409,
        "channelTotalViews": "1,710,167,563",
    }
    calls: list[dict] = []

    def fake_call(workload, actor_id, run_input, run_meta=None):
        calls.append({"workload": workload, "actor_id": actor_id, "run_input": run_input})
        if run_meta is not None:
            run_meta["cost_usd"] = 0.004
        return [item]

    monkeypatch.setattr(ac, "_call_actor_with_failover", fake_call)
    meta: dict = {}
    stats = ac.fetch_youtube_channel_stats("https://www.youtube.com/@LofiGirl", run_meta=meta)

    assert stats["followers_count"] == 13100000
    assert stats["post_count"] == 409
    assert stats["raw_json"] == item
    assert meta["cost_usd"] == 0.004
    assert calls[0]["workload"] == "youtube"
    assert calls[0]["actor_id"] == "streamers/youtube-scraper"
    assert calls[0]["run_input"]["startUrls"][0]["url"] == "https://www.youtube.com/@LofiGirl"


def test_youtube_hidden_subscriber_count_is_null_with_a_reason(monkeypatch):
    monkeypatch.setattr(
        ac, "_call_actor_with_failover",
        lambda *args, **kwargs: [{"channelName": "Hidden Count", "numberOfSubscribers": None,
                                  "channelTotalVideos": 12}],
    )
    stats = ac.fetch_youtube_channel_stats("@hidden")

    assert stats["followers_count"] is None
    assert stats["post_count"] == 12
    assert "hides its subscriber count" in stats["reason"]


def test_youtube_channel_not_found_is_null(monkeypatch):
    monkeypatch.setattr(
        ac, "_call_actor_with_failover",
        lambda *args, **kwargs: [{"error": "CHANNEL_DOES_NOT_EXIST",
                                  "note": "Channel does not exist"}],
    )
    stats = ac.fetch_youtube_channel_stats("@missing")

    assert stats["followers_count"] is None
    assert "CHANNEL_DOES_NOT_EXIST" in stats["reason"]
    assert "not found" in stats["reason"]


def test_a_missing_youtube_token_raises_before_any_actor_call(monkeypatch):
    client = MagicMock()
    monkeypatch.setattr(ac, "_get_tokens", lambda workload: ("", ""))
    monkeypatch.setattr(ac, "_get_client_for_token", client)

    with pytest.raises(ValueError, match="No Apify token configured for workload: youtube"):
        ac.fetch_youtube_channel_stats("@spacelyon")

    client.assert_not_called()


def test_fetch_profile_stats_routes_youtube_to_the_channel_fetcher(monkeypatch):
    monkeypatch.setattr(
        ac, "fetch_youtube_channel_stats",
        lambda account, run_meta=None: {"followers_count": 12345, "raw_json": {"x": 1}},
    )
    stats = ac.fetch_profile_stats("youtube", "@spacelyon")

    assert stats["followers_count"] == 12345


def test_youtube_subscribers_are_stored_in_the_followers_column():
    db = FakeDb([_competitor(platform="youtube", id="c-yt")])

    def fetch(platform, account, run_meta=None):
        assert platform == "youtube"
        assert account == "https://www.youtube.com/@spacelyon"
        return {"followers_count": 12345, "post_count": 88, "raw_json": {"numberOfSubscribers": 12345}}

    status = capture_profile_for_row(
        db, _competitor(platform="youtube", id="c-yt"), "cap-yt", fetch=fetch,
    )

    snapshot = db.tables["competitor_profile_snapshots"][0]
    assert snapshot["followers"] == 12345, "the followers column holds subscribers for YouTube"
    assert snapshot["posts_count"] == 88
    assert status.status == "ok"


def test_youtube_reason_is_recorded_when_the_count_is_hidden():
    db = FakeDb([_competitor(platform="youtube", id="c-yt")])

    def fetch(platform, account, run_meta=None):
        return {"followers_count": None, "reason": "the channel hides its subscriber count"}

    status = capture_profile_for_row(
        db, _competitor(platform="youtube", id="c-yt"), "cap-yt", fetch=fetch,
    )

    assert status.status == "empty"
    assert "hides its subscriber count" in status.message
    assert db.tables["competitor_profile_snapshots"][0]["followers"] is None


def test_a_quota_error_stops_the_profile_batch_and_records_skipped_targets():
    rows = [
        _competitor(platform="youtube", id="c-yt-1"),
        _competitor(platform="youtube", id="c-yt-2"),
        _competitor(platform="youtube", id="c-yt-3"),
    ]
    db = FakeDb(rows)
    calls: list[str] = []

    def fetch(platform, account, run_meta=None):
        calls.append(account)
        raise RuntimeError("Apify quota exceeded: not enough remaining usage")

    statuses = capture_profiles_only(db, rows, fetch=fetch)

    assert [status.status for status in statuses] == ["error", "skipped", "skipped"]
    assert "quota" in statuses[0].message.lower()
    assert all("skipped after an Apify quota/credit error" in status.message for status in statuses[1:])
    assert calls == ["https://www.youtube.com/@spacelyon"], "only the first target is called"
    snapshots = db.tables["competitor_profile_snapshots"]
    assert len(snapshots) == 1, "the failed row keeps its normal NULL snapshot; skipped rows write none"
    assert snapshots[0]["competitor_id"] == "c-yt-1"
    assert snapshots[0]["followers"] is None


def test_an_ordinary_error_does_not_stop_the_profile_batch():
    rows = [
        _competitor(platform="youtube", id="c-yt-1"),
        _competitor(platform="youtube", id="c-yt-2"),
    ]
    db = FakeDb(rows)
    calls: list[str] = []

    def fetch(platform, account, run_meta=None):
        calls.append(account)
        if len(calls) == 1:
            raise RuntimeError("temporary scrape failure")
        return {"followers_count": 12345, "raw_json": {"numberOfSubscribers": 12345}}

    statuses = capture_profiles_only(db, rows, fetch=fetch)

    assert statuses[0].status == "error"
    assert statuses[1].status == "ok"
    assert statuses[1].followers == 12345
    assert len(calls) == 2, "an ordinary error still lets the next row run"


def test_facebook_page_info_reraises_a_quota_error(monkeypatch):
    def quota(*_args, **_kwargs):
        raise RuntimeError("Apify quota exceeded: not enough remaining usage")

    monkeypatch.setattr(ac, "_call_actor_with_failover", quota)

    with pytest.raises(RuntimeError, match="quota"):
        ac.fetch_facebook_page_info("https://www.facebook.com/spacelyon")


def test_the_cli_platform_filter_limits_the_plan_to_one_platform(monkeypatch, capsys):
    db = FakeDb([
        _competitor(platform="facebook", id="c-fb"),
        _competitor(platform="youtube", id="c-yt"),
    ])
    monkeypatch.setattr(ad_capture, "get_db", lambda: db)

    rc = ad_capture.main([
        "--all-active", "--profiles-only", "--platform", "youtube", "--dry-run",
    ])

    out = capsys.readouterr().out
    assert rc == 0
    assert "platform=youtube" in out
    assert "platform=facebook" not in out
    assert "cap=$0.25" in out
