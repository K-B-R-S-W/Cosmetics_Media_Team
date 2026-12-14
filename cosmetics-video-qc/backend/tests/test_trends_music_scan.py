"""Latest Music job: chart, sound matching, cache, shortlist kept. No network."""

from __future__ import annotations

from datetime import datetime, timezone

import pytest

import trends.music_scan as music_scan
from trends.constants import MUSIC_MAX_REEL_SOUNDS, MUSIC_MAX_SOUND_SEARCHES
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


def _reels(db, sound, artist, count, platform="tiktok", original=False, views=1000, sound_id=None, relevance=0.9):
    for i in range(count):
        db.tables.setdefault("trend_items", []).append({
            "video_id": f"{platform}:{sound}{artist}{i}" if platform != "tiktok" else f"{abs(hash(sound + artist)) % 10**9}{i}",
            "platform": platform, "link": f"https://example.com/{sound}/{i}", "views": views + i, "likes": 10,
            "sound_title": sound, "sound_artist": artist, "sound_original": original, "relevance_score": relevance,
            "sound_id": sound_id or f"id-{sound}"})


def test_aggregate_keeps_the_best_reel_per_sound_and_ranks_by_its_views():
    items = [
        {"video_id": "a1", "platform": "tiktok", "views": 100, "likes": 5, "sound_title": "The Spins", "sound_artist": "Mac Miller", "sound_id": "S1", "link": "l1"},
        {"video_id": "a2", "platform": "instagram", "views": 9000, "likes": 5, "sound_title": "the spins!", "sound_artist": "Mac Miller", "sound_id": "S1", "link": "l2"},
        {"video_id": "b1", "platform": "tiktok", "views": 50000, "likes": 9, "sound_title": "original sound - x", "sound_artist": "x", "sound_original": True, "sound_id": "S2", "link": "l3"},
        {"video_id": "c1", "platform": "tiktok", "views": 10, "likes": 1, "sound_title": "Once Only", "sound_artist": "Y", "sound_id": "S3", "link": "l4"},
        {"video_id": "f1", "platform": "facebook", "views": 99999, "sound_title": "Hidden", "sound_artist": "Z"},
    ]
    out = aggregate_sounds(items)
    assert [s["title"] for s in out] == ["original sound - x", "The Spins", "Once Only"]  # by best reel views
    spins = out[1]
    assert (spins["reel_count"], spins["reel_video_id"], spins["reel_views"], spins["reel_platform"]) == (2, "a2", 9000, "instagram")
    assert spins["reel_platforms"] == ["instagram", "tiktok"] and spins["original"] is False
    assert out[0]["original"] is True


def test_the_list_is_capped():
    items = [{"video_id": f"v{i}", "platform": "tiktok", "views": i, "sound_title": f"Song {i}", "sound_artist": "A", "sound_id": str(i)} for i in range(MUSIC_MAX_REEL_SOUNDS + 9)]
    assert len(aggregate_sounds(items)) == MUSIC_MAX_REEL_SOUNDS


def test_a_licensed_sound_is_matched_once_then_cached_and_plays_on_youtube():
    db = FakeDb()
    _reels(db, "The Spins", "Mac Miller", 1, views=70000, sound_id="S1")
    yt = FakeYoutube(search={"The Spins Mac Miller": "spins1"})
    first = run_music_job(db, getter=yt, now=NOW)
    assert first["sounds_searched"] == 1 and first["sound_songs"] == 1
    row = next(r for r in db.tables["trend_music"] if r["video_id"] == "spins1")
    assert row["source"] == "sound" and row["reel_views"] == 70000 and row["reel_platform"] == "tiktok"
    assert row["reel_video_id"] and row["sound_original"] is False
    assert len(yt.searches()) == 1 and yt.searches()[0][1]["videoCategoryId"] == "10"
    assert db.tables["trend_sound_matches"][0]["video_id"] == "spins1"

    second = FakeYoutube(search={"The Spins Mac Miller": "spins1"})
    again = run_music_job(db, getter=second, now=NOW)
    assert again["sounds_searched"] == 0 and second.searches() == []
    assert again["sound_songs"] == 1


def test_original_sounds_are_not_listed_and_cost_no_quota():
    db = FakeDb()
    _reels(db, "original sound - mioxide", "mio", 1, original=True, views=2_100_000, sound_id="7638708454420433695")
    _reels(db, "Original audio", "kacishiers", 1, platform="instagram", original=True, views=9_000_000, sound_id="IG1")
    yt = FakeYoutube()
    result = run_music_job(db, getter=yt, now=NOW)
    assert not [r for r in db.tables.get("trend_music", []) if r["source"] == "sound"]
    assert yt.searches() == [] and result["sounds_searched"] == 0 and result["sound_songs"] == 0


def test_reels_that_are_not_relevant_to_the_shop_give_no_songs():
    db = FakeDb()
    _reels(db, "Viral Song", "Someone", 1, views=50_000_000, relevance=0.2, sound_id="V1")
    _reels(db, "Skincare Song", "Someone Else", 1, views=1_000, relevance=0.8, sound_id="V2")
    yt = FakeYoutube(search={"Viral Song Someone": "viral1", "Skincare Song Someone Else": "skin1"})
    run_music_job(db, getter=yt, now=NOW)
    ids = [r["video_id"] for r in db.tables["trend_music"] if r["source"] == "sound"]
    assert ids == ["skin1"]
    assert [q["q"] for _, q in yt.searches()] == ["Skincare Song Someone Else"]


def test_a_song_with_no_youtube_match_is_not_listed_and_is_not_searched_again():
    db = FakeDb()
    _reels(db, "Obscure Song", "Nobody", 1, sound_id="S9")
    run_music_job(db, getter=FakeYoutube(), now=NOW)
    assert db.tables["trend_sound_matches"][0]["video_id"] is None
    assert not [r for r in db.tables["trend_music"] if r["source"] == "sound"]
    yt = FakeYoutube()
    run_music_job(db, getter=yt, now=NOW)
    assert yt.searches() == []


def test_searches_per_run_are_capped():
    db = FakeDb()
    for n in range(MUSIC_MAX_SOUND_SEARCHES + 5):
        _reels(db, f"Song {n}", "Artist", 1, sound_id=f"S{n}", views=1000 + n)
    yt = FakeYoutube()
    result = run_music_job(db, getter=yt, now=NOW)
    assert result["sounds_searched"] == MUSIC_MAX_SOUND_SEARCHES
    assert len(yt.searches()) == MUSIC_MAX_SOUND_SEARCHES


def test_a_chart_song_that_a_reel_also_uses_carries_both_facts():
    db = FakeDb()
    _reels(db, "Song A", "Artist A", 1, views=500, sound_id="S1")
    yt = FakeYoutube(search={"Song A Artist A": "lk1"})
    run_music_job(db, getter=yt, now=NOW)
    row = next(r for r in db.tables["trend_music"] if r["video_id"] == "lk1")
    assert row["regions"] == ["lk"] and row["reel_views"] == 500 and row["source"] == "chart"


def test_clip_and_tag_survive_a_refresh():
    db = FakeDb()
    run_music_job(db, getter=FakeYoutube(), now=NOW)
    for row in db.tables["trend_music"]:
        if row["video_id"] == "lk1":
            row.update(clip_start_sec=60, clip_end_sec=75, sound_type="end")
    run_music_job(db, getter=FakeYoutube(), now=NOW)
    row = next(r for r in db.tables["trend_music"] if r["video_id"] == "lk1")
    assert (row["clip_start_sec"], row["clip_end_sec"], row["sound_type"]) == (60, 75, "end")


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


def test_upsert_gives_every_row_the_same_keys_and_an_updated_at():
    from trends import repository

    sent = []

    class Db:
        def table(self, _):
            return self

        def upsert(self, rows, on_conflict=None):
            sent.extend(rows)
            return self

        def execute(self):
            return self

    repository.upsert_music(Db(), [{"video_id": "a", "id": 5, "song": "x", "updated_at": None}, {"video_id": "b", "reel_views": 3}])
    assert {frozenset(r) for r in sent} == {frozenset({"video_id", "song", "reel_views", "updated_at"})}
    assert all(r["updated_at"] for r in sent) and all("id" not in r for r in sent)


@pytest.fixture(autouse=True)
def _chart_on(monkeypatch):
    monkeypatch.setattr(music_scan, "MUSIC_INCLUDE_CHART", True)


def test_the_official_chart_is_not_fetched_by_default(monkeypatch):
    monkeypatch.setattr(music_scan, "MUSIC_INCLUDE_CHART", False)
    db = FakeDb()
    _reels(db, "Skincare Song", "Artist", 1, views=500, sound_id="S1")
    yt = FakeYoutube(search={"Skincare Song Artist": "skin1"})
    result = run_music_job(db, getter=yt, now=NOW)
    assert result["chart_songs"] == 0
    assert [r["video_id"] for r in db.tables["trend_music"]] == ["skin1"]
    assert not [c for c in yt.calls if c[1].get("chart")]  # no mostPopular chart call


def test_a_song_that_no_relevant_reel_uses_any_more_stops_being_listed_but_keeps_its_row():
    db = FakeDb()
    _reels(db, "Old Song", "Artist", 1, relevance=0.9, sound_id="S1")
    yt = FakeYoutube(search={"Old Song Artist": "old1"})
    run_music_job(db, getter=yt, now=NOW)
    assert next(r for r in db.tables["trend_music"] if r["video_id"] == "old1")["reel_video_id"]
    db.tables["trend_items"].clear()
    _reels(db, "New Song", "Artist", 1, relevance=0.9, sound_id="S2")
    run_music_job(db, getter=FakeYoutube(search={"New Song Artist": "new1"}), now=NOW)
    old = next(r for r in db.tables["trend_music"] if r["video_id"] == "old1")
    assert old["reel_video_id"] is None and old["reel_count"] == 0 and old["reel_views"] is None
