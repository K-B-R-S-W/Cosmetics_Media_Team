"""P4.1 STEP 3/4 — the reusable competitor capture (mocked actors, no live call).

Covers the advertiser guard, the latest-3 rule, the stable ad id (including the
deterministic fingerprint when the actor returns no id), raw_json/metrics, one
snapshot per ad per capture, one profile snapshot per platform per capture with
NULL for a missing follower count, one capture_id for everything, verified_at only
after a successful profile scrape, and one platform failing without aborting the
others.
"""

from __future__ import annotations

import uuid
from unittest.mock import MagicMock

from competitors.ad_capture import (
    capture_competitor,
    capture_ads_for_row,
    capture_profile_for_row,
    keep_latest_ads,
    advertiser_matches,
)
from competitors.apify_client import _normalize_meta_ad, ad_metrics


class _Query:
    def __init__(self, db, name):
        self.db = db
        self.name = name
        self.filters: list[tuple[str, object]] = []
        self._limit = None
        self.pending: dict | None = None
        self.pending_many: list | None = None
        self.conflict: str | None = None
        self.op: str | None = None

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

    def upsert(self, records, on_conflict=None, ignore_duplicates=False):
        self.op, self.pending_many, self.conflict = "upsert", list(records), on_conflict
        self.db._upsert(self.name, self.pending_many, self.conflict)
        return self

    def insert(self, record):
        self.op, self.pending = "insert", dict(record)
        self.db._insert(self.name, self.pending)
        return self

    def update(self, values):
        self.op, self.pending = "update", dict(values)
        return self

    def execute(self):
        rows = self.db._rows(self.name)
        for column, value in self.filters:
            rows = [row for row in rows if str(row.get(column)) == str(value)]
        if self.op == "update":
            self.db.updates.append((self.name, dict(self.pending), list(self.filters)))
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
        self.updates: list[tuple] = []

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
        "id": "c-1",
        "name": "Spa Ceylon",
        "platform": platform,
        "handle": "https://facebook.com/spacelyon",
        "profile_url": "https://facebook.com/spacelyon",
        "facebook_page_id": "15087023444",
        "is_active": True,
        "verified_at": None,
    }
    row.update(overrides)
    return row


def _ad(ad_id="ad-1", start="2026-10-01", page_id="15087023444", **overrides):
    """A Meta ad item passed through the REAL normaliser (the shape the capture sees)."""
    item = {
        "adArchiveID": ad_id,
        "page_id": page_id,
        "page_name": "Spa Ceylon",
        "ad_creative_bodies": ["Glow serum"],
        "ad_delivery_start_time": start,
        "is_active": True,
        "publisher_platforms": ["facebook"],
        "likes": 10,
        "comments": 2,
        "impressions": "1000-5000",
        "spend": {"lower_bound": "100", "upper_bound": "499", "currency": "LKR"},
    }
    item.update(overrides)
    return _normalize_meta_ad(item, "Spa Ceylon", country="LK")



def _fake_fetch(ads_by_platform):
    calls: list[dict] = []

    def fetch(platform, account, n, **kwargs):
        calls.append({"platform": platform, "account": account, "n": n, **kwargs})
        value = ads_by_platform.get(platform, [])
        if isinstance(value, Exception):
            raise value
        if kwargs.get("run_meta") is not None:
            kwargs["run_meta"]["items"] = len(value)
            kwargs["run_meta"]["cost_usd"] = 0.0
        return value

    return fetch, calls


def _fake_profile(stats_by_platform):
    def fetch(platform, account, run_meta=None):
        value = stats_by_platform.get(platform)
        if isinstance(value, Exception):
            raise value
        return value

    return fetch


def test_the_advertiser_guard_drops_a_foreign_ad():
    competitor = _competitor()
    assert advertiser_matches(_ad(), competitor) == (True, "page id")
    foreign = _ad(ad_id="ad-x", page_id="999", page_name="Someone Else Ltd")
    assert advertiser_matches(foreign, competitor) == (False, "page id")


def test_the_advertiser_guard_keeps_an_unidentifiable_ad():
    ad = {"ad_archive_id": "x", "ad_text": "no page info"}
    assert advertiser_matches(ad, _competitor()) == (True, "unidentified")


def test_only_the_newest_three_ads_are_kept():
    ads = [_ad(ad_id=f"ad-{index}", start=f"2026-10-{index:02d}") for index in range(1, 6)]
    kept = keep_latest_ads(ads, 3)
    assert [ad["ad_archive_id"] for ad in kept] == ["ad-5", "ad-4", "ad-3"]


def test_metrics_keep_missing_values_null_and_read_the_spend_bounds():
    metrics = ad_metrics({
        "likes": 10,
        "shares": None,
        "spend": {"lower_bound": "100", "upper_bound": "499", "currency": "LKR"},
        "extra_number": 7,
    })
    assert metrics["likes"] == 10
    assert metrics["comments"] is None
    assert metrics["shares"] is None
    assert metrics["views"] is None
    assert metrics["spend_lower"] == "100"
    assert metrics["spend_upper"] == "499"
    assert metrics["spend_currency"] == "LKR"
    assert metrics["extra_number"] == 7


def test_a_capture_keeps_the_newest_three_when_three_are_asked_for():
    db = FakeDb([_competitor()])
    fetch, calls = _fake_fetch({"meta": [
        _ad(ad_id="ad-1", start="2026-10-01"),
        _ad(ad_id="ad-2", start="2026-10-02"),
        _ad(ad_id="ad-3", start="2026-10-03"),
        _ad(ad_id="ad-4", start="2026-10-04"),
        _ad(ad_id="ad-9", start="2026-10-09", page_id="999", page_name="Someone Else"),
    ]})
    status = capture_ads_for_row(db, _competitor(), "capture-1", fetch=fetch,
                                 ads_per_competitor=3, now="2026-11-04T00:00:00+00:00")

    assert calls[0]["n"] == 30, "the actor is asked for up to 30 because it cannot sort by recency"
    assert calls[0]["page_id"] == "15087023444"
    assert status.dropped == 1
    assert status.kept == 3
    assert status.returned_only == 1
    rows = db.tables["competitor_ads"]
    # The newest three are kept with a snapshot; the 4th returned ad is stored too.
    assert [row["ad_archive_id"] for row in rows] == ["ad-4", "ad-3", "ad-2", "ad-1"]
    # raw_json is the complete actor item; metrics carry the named numbers.
    assert rows[0]["raw_json"]["adArchiveID"] == "ad-4"
    assert rows[0]["metrics"]["likes"] == 10
    assert rows[0]["metrics"]["shares"] is None
    assert rows[0]["country_captured"] == "LK", "from the query, never a constant in the normaliser"
    assert len(db.tables["competitor_ad_snapshots"]) == 3
    assert {row["ads_per_competitor"] for row in db.tables["competitor_ad_snapshots"]} == {3}


def test_every_returned_ad_is_marked_as_returned_but_only_the_newest_n_get_snapshots():
    db = FakeDb([_competitor()])
    fetch, _calls = _fake_fetch({"meta": [
        _ad(ad_id=f"ad-{index}", start=f"2026-10-{index:02d}") for index in range(1, 6)
    ]})
    status = capture_ads_for_row(db, _competitor(), "capture-1", fetch=fetch,
                                 ads_per_competitor=2, now="2026-11-04T00:00:00+00:00")
    rows = {row["ad_archive_id"]: row for row in db.tables["competitor_ads"]}
    assert set(rows) == {"ad-1", "ad-2", "ad-3", "ad-4", "ad-5"}
    assert {row["last_returned_capture_id"] for row in rows.values()} == {"capture-1"}
    assert status.kept == 2 and status.returned_only == 3
    snapshotted = {row["ad_id"] for row in db.tables["competitor_ad_snapshots"]}
    assert snapshotted == {rows["ad-5"]["id"], rows["ad-4"]["id"]}


def test_a_later_capture_does_not_return_an_ended_ad_and_never_duplicates_a_row():
    db = FakeDb([_competitor()])
    first, _ = _fake_fetch({"meta": [_ad(ad_id="ad-1"), _ad(ad_id="ad-2", start="2026-10-02")]})
    capture_ads_for_row(db, _competitor(), "capture-1", fetch=first, ads_per_competitor=1,
                        now="2026-11-04T00:00:00+00:00")
    second, _ = _fake_fetch({"meta": [_ad(ad_id="ad-2", start="2026-10-02")]})
    capture_ads_for_row(db, _competitor(), "capture-2", fetch=second, ads_per_competitor=1,
                        now="2026-11-05T00:00:00+00:00")
    rows = {row["ad_archive_id"]: row for row in db.tables["competitor_ads"]}
    assert len(db.tables["competitor_ads"]) == 2, "no duplicate row for a re-captured ad"
    assert rows["ad-2"]["last_returned_capture_id"] == "capture-2"
    assert rows["ad-1"]["last_returned_capture_id"] == "capture-1", "not returned again: left alone"


def test_capture_still_works_when_the_returned_column_is_not_migrated_yet():
    import competitors.ad_capture as module

    class _NoColumnDb(FakeDb):
        def _upsert(self, name, records, on_conflict):
            if name == "competitor_ads" and any("last_returned_capture_id" in r for r in records):
                raise RuntimeError("column competitor_ads.last_returned_capture_id does not exist")
            super()._upsert(name, records, on_conflict)

    module._returned_column_missing = False
    try:
        db = _NoColumnDb([_competitor()])
        fetch, _calls = _fake_fetch({"meta": [_ad(ad_id="ad-1"), _ad(ad_id="ad-2", start="2026-10-02")]})
        status = capture_ads_for_row(db, _competitor(), "capture-1", fetch=fetch,
                                     ads_per_competitor=1, now="2026-11-04T00:00:00+00:00")
        assert status.kept == 1 and status.returned_only == 1
        assert len(db.tables["competitor_ads"]) == 2
        assert all("last_returned_capture_id" not in row for row in db.tables["competitor_ads"])
    finally:
        module._returned_column_missing = False


def test_tiktok_ads_are_skipped_and_the_library_actor_is_never_called():
    """P4.1 A2 follow-up T1: TikTok has no LK ad data, so no money is spent on it."""
    from competitors.ad_capture import TIKTOK_SKIP_MESSAGE

    db = FakeDb([_competitor(platform="tiktok")])
    fetch, calls = _fake_fetch({"tiktok": []})
    status = capture_ads_for_row(db, _competitor(platform="tiktok"), "capture-1",
                                 fetch=fetch, ads_per_competitor=2)
    assert status.status == "skipped"
    assert status.message == TIKTOK_SKIP_MESSAGE
    assert calls == [], "the TikTok ad library actor is never called"
    assert db.tables["competitor_ads"] == []


def test_a_blank_actor_item_is_reported_as_empty_not_ok():
    """P4.1 A2 follow-up: a page with no active ads answers with one blank item."""
    db = FakeDb([_competitor()])
    blank = _normalize_meta_ad({}, "Spa Ceylon", country="LK")
    fetch, _calls = _fake_fetch({"meta": [blank]})
    status = capture_ads_for_row(db, _competitor(), "capture-1", fetch=fetch,
                                 ads_per_competitor=2, now="2026-11-04T00:00:00+00:00")
    assert status.kept == 0
    assert status.dropped == 0
    assert status.status == "empty", "never 'ok' when nothing was stored"
    assert "blank item" in status.message
    assert db.tables["competitor_ads"] == []


def test_a_guard_that_drops_everything_says_so():
    db = FakeDb([_competitor()])
    fetch, _calls = _fake_fetch({"meta": [
        _ad(ad_id="ad-x", page_id="999", page_name="Someone Else Ltd"),
    ]})
    status = capture_ads_for_row(db, _competitor(), "capture-1", fetch=fetch,
                                 ads_per_competitor=2, now="2026-11-04T00:00:00+00:00")
    assert status.kept == 0
    assert status.dropped == 1
    assert status.status == "empty"
    assert "advertiser guard dropped all 1" in status.message


def test_a_second_capture_reuses_the_same_ad_id_and_appends_a_snapshot():
    db = FakeDb([_competitor()])
    fetch, _calls = _fake_fetch({"meta": [_ad(ad_id="ad-1")]})
    capture_ads_for_row(db, _competitor(), "capture-1", fetch=fetch, now="2026-11-04T00:00:00+00:00")
    first_ids = [row["id"] for row in db.tables["competitor_ads"]]
    capture_ads_for_row(db, _competitor(), "capture-2", fetch=fetch, now="2026-11-05T00:00:00+00:00")

    assert [row["id"] for row in db.tables["competitor_ads"]] == first_ids, "one stable row per ad"
    snapshots = db.tables["competitor_ad_snapshots"]
    assert len(snapshots) == 2, "one snapshot per ad per capture, including the first"
    assert {snapshot["capture_id"] for snapshot in snapshots} == {"capture-1", "capture-2"}
    assert all(snapshot["ad_id"] == first_ids[0] for snapshot in snapshots)


def test_without_an_actor_id_the_fingerprint_is_deterministic():
    db = FakeDb([_competitor()])
    no_id = _ad(ad_id="")
    fetch, _calls = _fake_fetch({"meta": [no_id]})
    capture_ads_for_row(db, _competitor(), "capture-1", fetch=fetch)
    first = db.tables["competitor_ads"][0]["ad_archive_id"]
    capture_ads_for_row(db, _competitor(), "capture-2", fetch=fetch)
    assert first.startswith("derived_")
    assert db.tables["competitor_ads"][0]["ad_archive_id"] == first
    assert len(db.tables["competitor_ads"]) == 1


def test_one_capture_id_covers_every_platform_and_a_failure_does_not_abort_the_others():
    rows = [
        _competitor(id="c-1"),
        _competitor(id="c-2", platform="instagram", handle="https://www.instagram.com/spacelyon"),
        _competitor(id="c-3", platform="tiktok", handle="https://www.tiktok.com/@spacelyon"),
    ]
    db = FakeDb(rows)
    ads = {"meta": [_ad(ad_id="ad-1")], "tiktok": RuntimeError("actor exploded")}
    fetch, _calls = _fake_fetch(ads)
    profiles = _fake_profile({
        "facebook": None,
        "instagram": {"followers_count": 12345, "following_count": 200, "post_count": 900,
                      "likes_total": None, "raw_json": {"followersCount": 12345}},
        # P4.1 A2 follow-up: the TikTok AD actor is never called any more, so the
        # isolation is proven with the platform that can still fail.
        "tiktok": RuntimeError("actor exploded"),
    })

    result = capture_competitor(
        "c-1", db=db, ad_fetch=fetch, profile_fetch=profiles,
    )

    assert len({snapshot["capture_id"] for snapshot in db.tables["competitor_ad_snapshots"]}) == 1
    assert {snapshot["capture_id"] for snapshot in db.tables["competitor_profile_snapshots"]} == {
        result.capture_id
    }
    assert result.errors and "tiktok" in result.errors[0]
    # the other platforms still produced their snapshots
    assert len(db.tables["competitor_profile_snapshots"]) == 3
    assert len(db.tables["competitor_ad_snapshots"]) == 1
    # the TikTok ad capture is skipped, never attempted
    tiktok_ads = [status for status in result.ads if status.platform == "tiktok"]
    assert tiktok_ads and tiktok_ads[0].status == "skipped"



def test_page_likes_come_from_the_stored_ad_payload_when_the_actor_has_no_token():
    """P4.1 A2 follow-up: Facebook page numbers without the extra page-info token."""
    from competitors.ad_capture import facebook_stats_from_ads

    db = FakeDb([_competitor()])
    db.tables["competitor_ads"] = [{
        "id": "ad-1",
        "competitor_name": "Spa Ceylon",
        "platform": "meta",
        "raw_json": {"pageName": "Spa Ceylon", "snapshot": {"pageLikeCount": 682499,
                                                            "pageCategories": ["Health/beauty"]}},
        "last_seen_at": "2026-11-04T10:00:00+00:00",
    }]
    stats = facebook_stats_from_ads(db, "Spa Ceylon")
    assert stats["likes_total"] == 682499
    assert stats["followers_count"] is None, "the payload has no follower count - never invented"
    assert stats["raw_json"]["source"] == "meta_ad_payload"


def test_no_page_likes_anywhere_returns_none():
    from competitors.ad_capture import facebook_stats_from_ads

    db = FakeDb([_competitor()])
    db.tables["competitor_ads"] = [{
        "id": "ad-1", "competitor_name": "Spa Ceylon", "platform": "meta",
        "raw_json": {"snapshot": {"body": {"text": "no likes here"}}},
        "last_seen_at": "2026-11-04T10:00:00+00:00",
    }]
    assert facebook_stats_from_ads(db, "Spa Ceylon") is None


def test_the_facebook_profile_row_stores_page_likes_and_a_null_follower_count():
    db = FakeDb([_competitor()])
    db.tables["competitor_ads"] = [{
        "id": "ad-1", "competitor_name": "Spa Ceylon", "platform": "meta",
        "raw_json": {"snapshot": {"pageLikeCount": 20482}},
        "last_seen_at": "2026-11-04T10:00:00+00:00",
    }]
    status = capture_profile_for_row(
        db, _competitor(), "capture-1", fetch=_fake_profile({"facebook": None}),
    )
    snapshot = db.tables["competitor_profile_snapshots"][0]
    assert snapshot["likes_total"] == 20482
    assert snapshot["followers"] is None
    assert status.followers is None
    assert "page likes" in (status.message or "")


def test_a_profile_snapshot_is_appended_with_null_for_a_missing_follower_count():
    db = FakeDb([_competitor()])
    profiles = _fake_profile({"facebook": None})
    status = capture_profile_for_row(db, _competitor(), "capture-1", fetch=profiles,
                                     now="2026-11-04T00:00:00+00:00")
    snapshot = db.tables["competitor_profile_snapshots"][0]
    assert snapshot["followers"] is None, "a platform without a follower count stores NULL, never 0"
    assert snapshot["following"] is None
    assert snapshot["posts_count"] is None
    assert snapshot["likes_total"] is None
    assert snapshot["capture_id"] == "capture-1"
    assert status.status == "empty"


def test_verified_at_is_set_only_after_a_successful_profile_scrape():
    db = FakeDb([_competitor(id="c-1")])
    capture_profile_for_row(db, _competitor(id="c-1"), "capture-1",
                            fetch=_fake_profile({"facebook": None}))
    assert db.updates == [], "typing a link never verifies it"

    capture_profile_for_row(
        db, _competitor(id="c-1"), "capture-2",
        fetch=_fake_profile({"facebook": {"followers_count": 1200, "following_count": 3,
                                         "post_count": 40, "likes_total": None}}),
        now="2026-11-04T10:00:00+00:00",
    )
    assert db.updates, "a scrape that returned the profile sets verified_at"
    _table, values, filters = db.updates[-1]
    assert values["verified_at"] == "2026-11-04T10:00:00+00:00"
    assert filters == [("id", "c-1")]


def test_a_profile_without_a_follower_count_is_not_reported_as_zero():
    db = FakeDb([_competitor()])
    status = capture_profile_for_row(
        db, _competitor(), "capture-1",
        fetch=_fake_profile({"facebook": {"following_count": 5, "post_count": 7}}),
    )
    assert status.followers is None
    assert db.tables["competitor_profile_snapshots"][0]["followers"] is None
    assert db.tables["competitor_profile_snapshots"][0]["following"] == 5

