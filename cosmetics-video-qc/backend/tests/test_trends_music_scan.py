"""Latest Music job: chart, sound matching, cache, shortlist kept. No network."""

from __future__ import annotations

from datetime import datetime, timezone

import pytest

import trends.music_scan as music_scan
from trends.constants import MUSIC_MAX_SOUND_SEARCHES
from trends.music_scan import aggregate_sounds, merge_music, run_music_job
from trends.youtube_scan import YoutubeKeyMissing

NOW = datetime(2026, 12, 14, 12, 0, tzinfo=timezone.utc)


class _Result:
    def __init__(self, data):
        self.data = data


class _Query:
    def __init__(self, db, name):
        self.db, self.name, self.op, self.payload = db, name, "select", None
        self.filters, self.row_limit, self.on_conflict = [], None, None

    @property
    def not_(self):
        return self

    def select(self, *a, **k):
        return self

    def eq(self, col, val):
        self.filters.append(("eq", col, val))
        return self

    def in_(self, col, vals):
        self.filters.append(("in", col, list(vals)))
        return self

    def is_(self, col, val):
        self.filters.append(("notnull", col, None))
        return self

    def order(self, *a, **k):
        return self

    def limit(self, n):
        self.row_limit = n
        return self

    def upsert(self, payload, on_conflict=None):
        self.op, self.payload, self.on_conflict = "upsert", payload, on_conflict
        return self

    def execute(self):
        rows = self.db.tables.setdefault(self.name, [])
        if self.op == "upsert":
            batch = self.payload if isinstance(self.payload, list) else [self.payload]
            for row in batch:
                for existing in rows:
                    if existing.get(self.on_conflict) == row.get(self.on_conflict):
                        existing.update(row)
                        break
                else:
                    rows.append({"id": len(rows) + 1, **row})
            return _Result(batch)
        out = list(rows)
        for kind, col, val in self.filters:
            if kind == "eq":
                out = [r for r in out if r.get(col) == val]
            elif kind == "in":
                out = [r for r in out if r.get(col) in val]
            elif kind == "notnull":
                out = [r for r in out if r.get(col) is not None]
        return _Result(out[: self.row_limit] if self.row_limit else out)


class FakeDb:
    def __init__(self):
        self.tables = {}

    def table(self, name):
        return _Query(self, name)


def _video(video_id, title, channel="Chan", views=1000):
    return {
        "id": video_id,
        "snippet": {"title": title, "channelTitle": channel, "publishedAt": "2026-12-01T00:00:00Z",
                    "thumbnails": {"high": {"url": f"https://i.ytimg.com/vi/{video_id}/hq.jpg"}}},
        "statistics": {"viewCount": str(views)},
    }


class FakeYoutube:
    def __init__(self, charts=None, search=None):
        self.calls = []
        self.charts = charts or {"LK": [_video("lk1", "Artist A - Song A (Official Video)", "A")],
                                 "US": [_video("us1", "Suzuki", "Fuerza Regida - Topic")]}
        self.search = search or {}

    def __call__(self, url, params):
        self.calls.append((url, dict(params)))
        if url.endswith("/search"):
            vid = self.search.get(params["q"])
            return 200, {"items": [{"id": {"videoId": vid}}] if vid else []}
        if params.get("chart") == "mostPopular":
            return 200, {"items": self.charts.get(params.get("regionCode"), [])}
        ids = params["id"].split(",")
        return 200, {"items": [_video(i, f"{i} title - X") for i in ids]}

    def searches(self):
        return [c for c in self.calls if c[0].endswith("/search")]


@pytest.fixture(autouse=True)
def _key(monkeypatch):
    monkeypatch.setattr(music_scan, "_api_key", lambda: "fake-key")


def _reels(db, sound, artist, count, platform="tiktok", original=False):
    for i in range(count):
        db.tables.setdefault("trend_items", []).append({
            "video_id": f"{platform}:{sound}{artist}{i}", "platform": platform, "sound_title": sound,
            "sound_artist": artist, "sound_original": original})


def test_chart_for_both_regions_with_ranks_and_clean_names():
    db, yt = FakeDb(), FakeYoutube()
    result = run_music_job(db, getter=yt, now=NOW)
    rows = {r["video_id"]: r for r in db.tables["trend_music"]}
    assert result["chart_songs"] == 2
    assert rows["lk1"]["regions"] == ["lk"] and rows["lk1"]["rank_lk"] == 1
    assert (rows["lk1"]["song"], rows["lk1"]["artist"]) == ("Song A", "Artist A")
    assert (rows["us1"]["song"], rows["us1"]["artist"]) == ("Suzuki", "Fuerza Regida")
    assert rows["us1"]["link"] == "https://www.youtube.com/watch?v=us1"
    assert all(c[1].get("videoCategoryId") == "10" for c in yt.calls if "chart" in c[1])
    assert result["quota_used"] == 2  # two 1-unit chart lists, no sounds


def test_a_song_in_both_regions_is_one_row_with_both_ranks():
    shared = _video("both", "Shared - Hit")
    db = FakeDb()
    run_music_job(db, getter=FakeYoutube(charts={"LK": [_video("x", "X - Y"), shared], "US": [shared]}), now=NOW)
    row = next(r for r in db.tables["trend_music"] if r["video_id"] == "both")
    assert row["regions"] == ["lk", "us"] and (row["rank_lk"], row["rank_us"]) == (2, 1)


def test_a_shortlist_survives_a_refresh_and_a_fallen_song_keeps_its_row():
    db = FakeDb()
    run_music_job(db, getter=FakeYoutube(), now=NOW)
    for row in db.tables["trend_music"]:
        if row["video_id"] == "lk1":
            row.update(status="shortlisted", shortlisted_at="2026-12-14T09:00:00+00:00")
    # lk1 falls off the LK chart
    run_music_job(db, getter=FakeYoutube(charts={"LK": [_video("new1", "N - M")], "US": []}), now=NOW)
    rows = {r["video_id"]: r for r in db.tables["trend_music"]}
    assert rows["lk1"]["status"] == "shortlisted" and rows["lk1"]["shortlisted_at"]
    assert rows["lk1"]["regions"] == [] and rows["lk1"]["rank_lk"] is None  # off the chart, still there
    assert rows["new1"]["regions"] == ["lk"]


def test_aggregate_skips_original_sounds_and_one_off_sounds():
    items = []
    for i in range(3):
        items.append({"video_id": f"t{i}", "platform": "tiktok", "sound_title": "The Spins", "sound_artist": "Mac Miller"})
    items.append({"video_id": "i1", "platform": "instagram", "sound_title": "the spins!", "sound_artist": "Mac Miller"})
    items.append({"video_id": "o1", "platform": "tiktok", "sound_title": "original sound - x", "sound_artist": "x", "sound_original": True})
    items.append({"video_id": "o2", "platform": "tiktok", "sound_title": "original sound - x", "sound_artist": "x", "sound_original": True})
    items.append({"video_id": "s1", "platform": "tiktok", "sound_title": "Once Only", "sound_artist": "Y"})
    items.append({"video_id": "f1", "platform": "facebook", "sound_title": "Hidden", "sound_artist": "Z"})
    out = aggregate_sounds(items)
    assert [(s["title"], s["reel_count"], s["reel_platforms"]) for s in out] == [("The Spins", 4, ["instagram", "tiktok"])]


def test_a_sound_is_matched_once_then_cached_so_the_next_run_does_not_search():
    db = FakeDb()
    _reels(db, "The Spins", "Mac Miller", 3)
    yt = FakeYoutube(search={"The Spins Mac Miller": "spins1"})
    first = run_music_job(db, getter=yt, now=NOW)
    assert first["sounds_searched"] == 1 and first["sound_songs"] == 1
    row = next(r for r in db.tables["trend_music"] if r["video_id"] == "spins1")
    assert row["source"] == "sound" and row["reel_count"] == 3 and row["reel_platforms"] == ["tiktok"]
    assert len(yt.searches()) == 1 and yt.searches()[0][1]["videoCategoryId"] == "10"
    assert db.tables["trend_sound_matches"][0]["video_id"] == "spins1"

    second = FakeYoutube(search={"The Spins Mac Miller": "spins1"})
    again = run_music_job(db, getter=second, now=NOW)
    assert again["sounds_searched"] == 0 and second.searches() == []
    assert again["sound_songs"] == 1


def test_an_unmatched_sound_is_remembered_and_not_shown_or_searched_again():
    db = FakeDb()
    _reels(db, "Obscure Song", "Nobody", 3)
    run_music_job(db, getter=FakeYoutube(), now=NOW)
    assert db.tables["trend_sound_matches"][0]["video_id"] is None
    assert [r for r in db.tables["trend_music"] if r["source"] == "sound"] == []
    yt = FakeYoutube()
    run_music_job(db, getter=yt, now=NOW)
    assert yt.searches() == []


def test_searches_per_run_are_capped():
    db = FakeDb()
    for n in range(MUSIC_MAX_SOUND_SEARCHES + 5):
        _reels(db, f"Song {n}", "Artist", 2)
    yt = FakeYoutube()
    result = run_music_job(db, getter=yt, now=NOW)
    assert result["sounds_searched"] == MUSIC_MAX_SOUND_SEARCHES
    assert len(yt.searches()) == MUSIC_MAX_SOUND_SEARCHES


def test_a_chart_song_that_reels_also_use_carries_both_facts():
    db = FakeDb()
    _reels(db, "Song A", "Artist A", 2)
    yt = FakeYoutube(search={"Song A Artist A": "lk1"})
    run_music_job(db, getter=yt, now=NOW)
    row = next(r for r in db.tables["trend_music"] if r["video_id"] == "lk1")
    assert row["regions"] == ["lk"] and row["reel_count"] == 2 and row["source"] == "chart"


def test_missing_key_is_a_clear_error_and_a_quota_error_is_not_swallowed(monkeypatch):
    monkeypatch.setattr(music_scan, "_api_key", lambda: "")
    with pytest.raises(YoutubeKeyMissing):
        run_music_job(FakeDb(), getter=FakeYoutube(), now=NOW)


def test_merge_keeps_shortlist_and_first_seen():
    existing = {"id": 5, "video_id": "v", "status": "shortlisted", "shortlisted_at": "t", "first_seen_at": "f",
                "regions": ["lk"], "rank_lk": 3, "rank_us": None, "reel_count": 0, "reel_platforms": [], "source": "chart"}
    incoming = {"video_id": "v", "source": "sound", "status": "new", "first_seen_at": "now", "regions": [],
                "rank_lk": None, "rank_us": None, "reel_count": 4, "reel_platforms": ["tiktok"], "sound_key": "k"}
    merged = merge_music(existing, incoming, now=NOW)
    assert merged["status"] == "shortlisted" and merged["first_seen_at"] == "f"
    assert merged["regions"] == ["lk"] and merged["rank_lk"] == 3 and merged["reel_count"] == 4
    assert merged["source"] == "chart" and "id" not in merged
