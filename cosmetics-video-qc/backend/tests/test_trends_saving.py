"""Saving: concurrent covers, a cooperative budget, and identical counts.

The incident this pins: a live scan reached SAVING with the FULL Apify result set,
downloaded covers one at a time at ~1.2 s per reel, and was SIGKILLed by the worker's
HardDeadline mid-save. Three properties are asserted here:

1. WALL TIME - a slow cover_store costs ~N/COVER_POOL_WORKERS, not N.
2. ISOLATION - a failing cover never fails the scan and never sets cover_key.
3. FIDELITY - inserted/refreshed are IDENTICAL to the sequential result, and a
   re-save of the same rows refreshes instead of duplicating (so the reels a budget
   stop left behind are picked up by the next scan).

No network, no database, no sleep longer than the fake store's own delay.
"""
from __future__ import annotations

import threading
import time
from datetime import datetime, timedelta, timezone

from trends.constants import (
    COVER_POOL_WORKERS,
    SAVE_BATCH_SIZE,
    SAVING_BUDGET_SEC,
    SCAN_HARD_TIMEOUT_SEC,
    SCAN_POST_COLLECT_MARGIN_SEC,
    TRENDS_RUN_DEADLINE_SEC,
)
from trends.worker import _persist_items, _partial_save_note

NOW = datetime(2026, 12, 2, 22, 13, 49, tzinfo=timezone.utc)


class FakeQuery:
    """The smallest PostgREST-shaped fake: insert and update by video_id."""

    def __init__(self, db, table):
        self.db = db
        self.table_name = table
        self.op = "select"
        self.payload = None
        self.filters = []

    def select(self, *args, **kwargs):
        return self

    def insert(self, payload):
        self.op = "insert"
        self.payload = payload
        return self

    def update(self, payload):
        self.op = "update"
        self.payload = payload
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def in_(self, column, values):
        self.filters.append((column, list(values)))
        return self

    def order(self, *args, **kwargs):
        return self

    def limit(self, value):
        return self

    def execute(self):
        rows = self.db.tables.setdefault(self.table_name, [])
        if self.op == "insert":
            stored = dict(self.payload)
            # Give every inserted row an id, the way PostgREST returns one, so a later
            # `.eq("id", ...)` update can match it.
            stored.setdefault("id", f"{self.table_name}-{len(rows) + 1}")
            if self.table_name == "trend_items":
                self.db.insert_order.append(stored.get("video_id"))
            rows.append(stored)
            return type("R", (), {"data": [dict(stored)]})()
        matched = list(rows)
        for column, value in self.filters:
            matched = [row for row in matched if row.get(column) == value]
        if self.op == "update":
            for row in matched:
                row.update(self.payload)
            return type("R", (), {"data": matched})()
        return type("R", (), {"data": matched})()


class FakeDb:
    def __init__(self):
        self.tables = {"trend_items": [], "trend_runs": [], "trend_seeds": []}
        self.insert_order: list[str | None] = []

    def table(self, name):
        return FakeQuery(self, name)


def _row(index: int) -> dict:
    """A normalised scan row, in the exact shape normalise_item produces."""
    video_id = f"v{index:03d}"
    return {
        "video_id": video_id,
        "link": f"https://www.tiktok.com/@c/video/{video_id}",
        "creator_name": "creator",
        "creator_followers": 1000,
        "views": 50_000,
        "likes": 10,
        "comments": 1,
        "shares": 100,
        "saves": 5,
        "length_sec": 10,
        # Recent enough for the default 30-day window, and not an ad.
        "posted_at": (NOW - timedelta(days=2)).isoformat(),
        "caption": "a caption",
        "language": "en",
        "country": "US",
        "is_ad": False,
        "cover_url": f"https://cdn.example/{video_id}.jpg",
        "video_url": None,
        "found_by": ["skincare meme"],
        "first_seen_at": NOW.isoformat(),
        "last_seen_at": NOW.isoformat(),
    }


def _raw_item(index: int) -> dict:
    """A RAW actor item, so run_scan_job's normalise+score path keeps it."""
    video_id = f"v{index:03d}"
    return {
        "id": video_id,
        "text": "a caption",
        "textLanguage": "en",
        "createTimeISO": (NOW - timedelta(days=2)).isoformat(),
        "isAd": False,
        "isSlideshow": False,
        "authorMeta": {"nickName": "creator", "fans": 1000},
        "videoMeta": {"coverUrl": f"https://cdn.example/{video_id}.jpg", "duration": 10},
        "webVideoUrl": f"https://www.tiktok.com/@c/video/{video_id}",
        "playCount": 50_000,
        "diggCount": 10,
        "shareCount": 100,
        "collectCount": 5,
        "commentCount": 1,
        "searchQuery": "skincare meme",
    }


class SlowCoverStore:
    """A deterministic fake: sleeps `delay` per call and records concurrency."""

    def __init__(self, delay: float, *, fail_for: set[str] | None = None):
        self.delay = delay
        self.fail_for = fail_for or set()
        self.calls: list[str] = []
        self.lock = threading.Lock()
        self.in_flight = 0
        self.max_in_flight = 0
        self.started_at: float | None = None

    def __call__(self, video_id: str, url: str | None) -> str | None:
        with self.lock:
            if self.started_at is None:
                self.started_at = time.monotonic()
            self.calls.append(video_id)
            self.in_flight += 1
            self.max_in_flight = max(self.max_in_flight, self.in_flight)
        try:
            time.sleep(self.delay)
            if video_id in self.fail_for:
                raise RuntimeError("cover exploded")
            return f"trends/covers/{video_id}.jpg"
        finally:
            with self.lock:
                self.in_flight -= 1


# --------------------------------------------------------------------------- #
# 1. Wall time                                                                #
# --------------------------------------------------------------------------- #
def test_slow_covers_finish_in_about_n_over_pool_time_not_n_times():
    """The measurement this whole change is for.

    12 reels at 50 ms each is 600 ms sequentially. With the 6-worker pool it must be
    roughly 2 rounds (~100 ms), never 12 rounds. The bound below is deliberately
    generous (<= 60% of sequential) so the test is not flaky on a busy machine, while
    still failing for any implementation that saves one cover at a time.
    """
    items = [_row(index) for index in range(12)]
    db = FakeDb()
    store = SlowCoverStore(0.05)

    started = time.monotonic()
    inserted, refreshed = _persist_items(db, items, {}, cover_store=store)
    elapsed = time.monotonic() - started

    sequential = 12 * store.delay
    assert inserted == 12
    assert refreshed == 0
    assert elapsed < sequential * 0.6, (
        f"took {elapsed:.3f}s against a {sequential:.3f}s sequential baseline "
        f"with {COVER_POOL_WORKERS} workers"
    )
    # Concurrency really happened, and never exceeded the pool bound.
    assert store.max_in_flight > 1
    assert store.max_in_flight <= COVER_POOL_WORKERS


def test_a_few_covers_do_not_pay_for_the_pool():
    """A single item still works (pool size is clamped to the item count)."""
    db = FakeDb()
    store = SlowCoverStore(0.0)
    inserted, _ = _persist_items(db, [_row(1)], {}, cover_store=store)
    assert inserted == 1
    assert store.max_in_flight == 1


# --------------------------------------------------------------------------- #
# 2. Isolation                                                                #
# --------------------------------------------------------------------------- #
def test_one_failing_cover_does_not_fail_the_scan_and_only_that_row_loses_its_key():
    items = [_row(index) for index in range(8)]
    db = FakeDb()
    store = SlowCoverStore(0.0, fail_for={"v003"})

    inserted, refreshed = _persist_items(db, items, {}, cover_store=store)

    assert inserted == 8, "every row is still written"
    assert refreshed == 0
    rows = {row["video_id"]: row for row in db.tables["trend_items"]}
    assert "cover_key" not in rows["v003"], "a failed cover must not set a key"
    assert rows["v000"]["cover_key"] == "trends/covers/v000.jpg"
    assert len(rows) == 8


def test_a_cover_store_that_raises_for_everything_still_writes_every_row():
    items = [_row(index) for index in range(6)]
    db = FakeDb()

    def always_boom(video_id, url):
        raise RuntimeError("storage down")

    inserted, _ = _persist_items(db, items, {}, cover_store=always_boom)
    assert inserted == 6
    assert all("cover_key" not in row for row in db.tables["trend_items"])


# --------------------------------------------------------------------------- #
# 3. Fidelity, and idempotent re-save                                         #
# --------------------------------------------------------------------------- #
def test_counts_and_order_are_identical_to_the_sequential_result():
    """inserted/refreshed, and the row order, must not change."""
    items = [_row(index) for index in range(10)]
    existing = {
        # v001 and v007 already exist: they must be REFRESHED, not inserted.
        "v001": {"video_id": "v001", "first_seen_at": "2026-11-01T00:00:00+00:00", "status": "new"},
        "v007": {"video_id": "v007", "first_seen_at": "2026-11-01T00:00:00+00:00", "status": "new"},
    }
    db = FakeDb()
    # Seed the fake table so the update query has rows to match.
    for row in existing.values():
        db.tables["trend_items"].append(dict(row))

    inserted, refreshed = _persist_items(db, items, existing, cover_store=SlowCoverStore(0.0))

    assert (inserted, refreshed) == (8, 2)
    # Writes happen on the calling thread, in the ORIGINAL order.
    assert db.insert_order == [f"v{index:03d}" for index in range(10) if index not in (1, 7)]


def test_resaving_the_same_rows_refreshes_instead_of_duplicating():
    """Saving is idempotent by video_id: that is what makes a budget stop safe.

    The reels a stopped save never reached are simply saved by the next scan: they
    are new rows there, and the ones already written are refreshed, never duplicated.
    """
    items = [_row(index) for index in range(5)]
    db = FakeDb()
    store = SlowCoverStore(0.0)

    first_inserted, first_refreshed = _persist_items(db, items, {}, cover_store=store)
    assert (first_inserted, first_refreshed) == (5, 0)
    assert len(db.tables["trend_items"]) == 5

    # A second scan sees all five as existing and refreshes them in place.
    existing = {row["video_id"]: dict(row) for row in db.tables["trend_items"]}
    second_inserted, second_refreshed = _persist_items(db, items, existing, cover_store=store)

    assert (second_inserted, second_refreshed) == (0, 5)
    assert len(db.tables["trend_items"]) == 5, "a re-save must never duplicate a row"
    # first_seen_at is preserved by merge_first_seen, not reset.
    assert db.tables["trend_items"][0]["first_seen_at"] == NOW.isoformat()


# --------------------------------------------------------------------------- #
# 4. The cooperative budget                                                   #
# --------------------------------------------------------------------------- #
def test_the_budget_stops_the_save_cleanly_between_rows():
    """When the deadline fires, saving stops and the caller closes the run."""
    items = [_row(index) for index in range(20)]
    db = FakeDb()
    seen: list[int] = []

    def spent_after_three() -> bool:
        return len(seen) >= 3

    def on_saved(done, total):
        seen.append(done)
        assert total == 20

    inserted, refreshed = _persist_items(
        db,
        items,
        {},
        cover_store=SlowCoverStore(0.0),
        deadline=spent_after_three,
        on_saved=on_saved,
    )

    # Three rows were written, then the budget stopped the loop.
    assert inserted == 3
    assert refreshed == 0
    assert len(db.tables["trend_items"]) == 3
    # The rest are simply not written: a later scan saves them (idempotent, above).
    assert len(items) - inserted == 17


def test_a_broken_deadline_clock_never_fails_the_scan():
    items = [_row(index) for index in range(3)]
    db = FakeDb()

    def broken() -> bool:
        raise RuntimeError("clock exploded")

    inserted, _ = _persist_items(
        db, items, {}, cover_store=SlowCoverStore(0.0), deadline=broken
    )
    assert inserted == 3, "a broken deadline must not stop or fail the save"


def test_the_budget_message_names_the_real_counts():
    note = _partial_save_note(47, 112)
    assert "47" in note and "112" in note
    assert "time limit" in note
    assert "next scan" in note


def test_the_budget_is_measured_from_scan_start_not_saving_start():
    """A scan that spent most of its window collecting still stops in time.

    The constant is a SCAN-START budget, so it must leave room for collecting inside
    the hard deadline rather than adding a second full window on top of it.
    """
    assert SAVING_BUDGET_SEC == 210
    assert SCAN_HARD_TIMEOUT_SEC == 240
    assert SAVING_BUDGET_SEC < SCAN_HARD_TIMEOUT_SEC
    # 30 s of explicit headroom for the final row write and the closing probe.
    assert SCAN_POST_COLLECT_MARGIN_SEC == 30
    assert SCAN_HARD_TIMEOUT_SEC - SAVING_BUDGET_SEC == SCAN_POST_COLLECT_MARGIN_SEC
    # Collection (150) + dataset read (20) still fits inside the saving budget.
    assert TRENDS_RUN_DEADLINE_SEC + 20 < SAVING_BUDGET_SEC


# --------------------------------------------------------------------------- #
# 6. The PIPELINE: chunked fetch -> write -> report                            #
# --------------------------------------------------------------------------- #
# The flaw these pin: "all covers, then all writes" meant the budget could not stop
# the cover phase, progress stayed 0 for the whole fetch, and a kill during covers
# lost every reel.
def test_wall_time_is_still_far_below_sequential_with_the_incident_delay():
    """(a) A slow cover, as in the incident, with a readable size.

    24 reels x 0.25 s sequential = 6.0 s. Chunked at 6 workers it is 4 rounds of 6,
    ~1.0 s. The delay is scaled down from the incident's 1.2 s so the unit test stays
    fast; the RATIO is what is asserted, and 1.2 s is measured for real by
    scratchpad/measure_saving.py.
    """
    items = [_row(index) for index in range(24)]
    db = FakeDb()
    store = SlowCoverStore(0.25)

    started = time.monotonic()
    inserted, _ = _persist_items(db, items, {}, cover_store=store)
    elapsed = time.monotonic() - started

    sequential = 24 * store.delay
    assert inserted == 24
    assert elapsed < sequential * 0.6, (
        f"took {elapsed:.2f}s against a {sequential:.2f}s sequential baseline"
    )
    assert store.max_in_flight > 1
    assert store.max_in_flight <= COVER_POOL_WORKERS


def test_the_deadline_stops_BETWEEN_CHUNKS_and_later_covers_are_never_fetched():
    """(b) The whole point of chunking: the budget stops the COVER phase.

    With a deadline that trips after the first chunk is written:
      * the save stops there;
      * the rows already written REALLY are in the table;
      * the counts equal the rows written;
      * covers for the later chunks are never fetched at all.
    """
    total = 40
    items = [_row(index) for index in range(total)]
    db = FakeDb()
    store = SlowCoverStore(0.01)  # fast, so only the deadline can stop it
    written_at_stop: list[int] = []

    def deadline() -> bool:
        # Trips once the first chunk (SAVE_BATCH_SIZE rows) has been written.
        return len(db.tables["trend_items"]) >= SAVE_BATCH_SIZE

    def on_saved(done, want):
        assert want == total
        if done >= SAVE_BATCH_SIZE:
            written_at_stop.append(done)

    inserted, refreshed = _persist_items(
        db, items, {}, cover_store=store, deadline=deadline, on_saved=on_saved
    )

    # It stopped after one chunk, and those rows exist for real.
    assert inserted == SAVE_BATCH_SIZE
    assert refreshed == 0
    assert len(db.tables["trend_items"]) == SAVE_BATCH_SIZE
    assert written_at_stop
    # Counts equal the rows actually written.
    assert inserted + refreshed == len(db.tables["trend_items"])
    # Covers for the LATER chunks were never fetched. This is the regression: with
    # "all covers first" every one of the 40 would already have been fetched.
    assert len(store.calls) <= SAVE_BATCH_SIZE, (
        f"fetched {len(store.calls)} covers; only the first chunk should have been"
    )
    fetched = set(store.calls)
    assert not any(f"v{index:03d}" in fetched for index in range(total - 1, SAVE_BATCH_SIZE - 1, -1))


def test_a_spent_budget_skips_covers_entirely_and_writes_nothing():
    """The budget checked BEFORE a chunk means no cover is even started."""
    items = [_row(index) for index in range(24)]
    db = FakeDb()
    store = SlowCoverStore(0.0)

    inserted, refreshed = _persist_items(
        db, items, {}, cover_store=store, deadline=lambda: True
    )

    assert (inserted, refreshed) == (0, 0)
    assert db.tables["trend_items"] == []
    assert store.calls == [], "no cover may be fetched once the budget is gone"


def test_progress_is_reported_long_before_all_covers_finish():
    """(c) on_saved fires during the save, not after every cover is done.

    This is what keeps the bar moving instead of sitting at 90% and jumping. Asserted
    with timestamps: the first report must land well before the last cover returns.
    """
    total = 48  # four chunks of 12
    items = [_row(index) for index in range(total)]
    db = FakeDb()
    store = SlowCoverStore(0.05)
    reports: list[tuple[float, int]] = []
    done_at: list[float] = []

    started = time.monotonic()

    def on_saved(done, want):
        assert want == total
        reports.append((time.monotonic(), done))

    _persist_items(db, items, {}, cover_store=store, on_saved=on_saved)
    done_at.append(time.monotonic())

    assert len(reports) == total, "every row reports"
    # Monotonic 1..N, never a jump from 0 to N.
    assert [done for _, done in reports] == list(range(1, total + 1))

    first_at = reports[0][0]
    last_cover_expected = store.started_at + (total / COVER_POOL_WORKERS) * store.delay
    # The FIRST report happens after the first chunk's covers, far earlier than the
    # whole cover phase. A "fetch everything, then write" version cannot pass this.
    assert first_at < last_cover_expected - 0.05, (
        f"first report at +{first_at - started:.2f}s, "
        f"whole cover phase ends near +{last_cover_expected - started:.2f}s"
    )
    # And the first report is well inside the run, not at its very end.
    assert first_at - started < (done_at[0] - started) * 0.6


def test_a_cover_failure_loses_only_that_rows_key():
    """(d) One failing cover must not cost the row, the chunk or its neighbours."""
    items = [_row(index) for index in range(24)]
    db = FakeDb()
    # v005 fails, and it is in the FIRST chunk; v018 is in the second.
    store = SlowCoverStore(0.0, fail_for={"v005", "v018"})

    inserted, _ = _persist_items(db, items, {}, cover_store=store)

    assert inserted == 24, "every row is still written"
    rows = {row["video_id"]: row for row in db.tables["trend_items"]}
    assert "cover_key" not in rows["v005"]
    assert "cover_key" not in rows["v018"]
    # The neighbours in the same chunk keep theirs.
    assert rows["v004"]["cover_key"] == "trends/covers/v004.jpg"
    assert rows["v006"]["cover_key"] == "trends/covers/v006.jpg"


def test_a_cover_that_overruns_its_budget_is_abandoned_not_awaited():
    """A cover slower than the remaining budget is skipped, not waited for.

    This is what stops one 10 s fetch from running past the soft deadline.
    """
    items = [_row(index) for index in range(4)]
    db = FakeDb()

    def glacial(video_id, url):
        time.sleep(5)
        return f"trends/covers/{video_id}.jpg"

    started = time.monotonic()
    inserted, _ = _persist_items(
        db, items, {}, cover_store=glacial, remaining=lambda: 0.15
    )
    elapsed = time.monotonic() - started

    assert inserted == 4, "the rows are still written"
    assert all("cover_key" not in row for row in db.tables["trend_items"])
    assert elapsed < 2.0, f"the per-cover budget must cap the wait, took {elapsed:.2f}s"


def test_an_exhausted_remaining_budget_skips_the_cover_without_waiting():
    items = [_row(index) for index in range(4)]
    db = FakeDb()
    store = SlowCoverStore(0.0)

    inserted, _ = _persist_items(
        db, items, {}, cover_store=store, remaining=lambda: 0.0
    )
    assert inserted == 4
    assert store.calls == [], "a spent budget must not start a cover fetch"
    assert all("cover_key" not in row for row in db.tables["trend_items"])


def test_the_pipelined_path_is_still_idempotent():
    """(e) A re-save refreshes in place: 0 inserted, N refreshed, no duplicates."""
    items = [_row(index) for index in range(24)]
    db = FakeDb()
    store = SlowCoverStore(0.0)

    assert _persist_items(db, items, {}, cover_store=store) == (24, 0)
    assert len(db.tables["trend_items"]) == 24

    existing = {row["video_id"]: dict(row) for row in db.tables["trend_items"]}
    assert _persist_items(db, items, existing, cover_store=store) == (0, 24)
    assert len(db.tables["trend_items"]) == 24
    # first_seen_at survives the refresh.
    assert db.tables["trend_items"][0]["first_seen_at"] == NOW.isoformat()


def test_the_counters_and_order_match_the_sequential_version_across_chunks():
    """inserted/refreshed and write order must not change with chunking."""
    total = 30  # 2.5 chunks, so a partial trailing chunk is covered
    items = [_row(index) for index in range(total)]
    existing = {
        # One existing row in the first chunk, one in the second, one in the third.
        "v002": {"video_id": "v002", "first_seen_at": "2026-11-01T00:00:00+00:00", "status": "new"},
        "v015": {"video_id": "v015", "first_seen_at": "2026-11-01T00:00:00+00:00", "status": "new"},
        "v028": {"video_id": "v028", "first_seen_at": "2026-11-01T00:00:00+00:00", "status": "new"},
    }
    db = FakeDb()
    for row in existing.values():
        db.tables["trend_items"].append(dict(row))

    inserted, refreshed = _persist_items(
        db, items, existing, cover_store=SlowCoverStore(0.0)
    )

    assert (inserted, refreshed) == (27, 3)
    # Inserts happen on the calling thread in the original order, chunk after chunk.
    assert db.insert_order == [
        f"v{index:03d}" for index in range(total) if index not in (2, 15, 28)
    ]



def test_a_budget_stop_closes_the_run_as_succeeded_with_the_real_counts(monkeypatch):
    """End to end through run_scan_job with a fake db and a fake actor.

    The run must NOT be failed: collecting and scoring completed. It is succeeded, its
    counters are the real ones, and error_msg carries the note so a person can see why
    it stopped. Nothing is written after the row leaves "running".
    """
    import trends.worker as worker_module

    # Force the budget to be spent immediately: the first row check stops the save.
    monkeypatch.setattr(worker_module, "SAVING_BUDGET_SEC", 0)

    db = FakeDb()
    db.tables["trend_seeds"] = [
        {"id": 1, "term": "skincare meme", "kind": "search", "is_active": True}
    ]
    db.tables["trend_runs"] = []

    def caller(payload, meta):
        meta["cost_usd"] = 0.006
        return [_raw_item(index) for index in range(4)]

    result = worker_module.run_scan_job(
        db,
        caller=caller,
        now=NOW,
        cover_store=SlowCoverStore(0.0),
    )

    run = db.tables["trend_runs"][-1]
    assert run["status"] == "succeeded", "a budget stop is not a failure"
    assert run["items_kept"] == 4
    assert "before the time limit" in (run["error_msg"] or "")
    assert result["stopped_early"] is True
    assert result["saved"] == 0, "nothing was written before the budget fired"
    assert result["saved_total"] == 4
    # The saved_t partial is reported honestly.
    assert "0 of 4" in run["error_msg"]


def test_a_scan_that_fits_its_budget_writes_every_row_and_no_note(monkeypatch):
    import trends.worker as worker_module

    # A generous budget: the whole save fits.
    monkeypatch.setattr(worker_module, "SAVING_BUDGET_SEC", 600)

    db = FakeDb()
    db.tables["trend_seeds"] = [
        {"id": 1, "term": "skincare meme", "kind": "search", "is_active": True}
    ]
    db.tables["trend_runs"] = []

    def caller(payload, meta):
        meta["cost_usd"] = 0.006
        return [_raw_item(index) for index in range(4)]

    result = worker_module.run_scan_job(
        db, caller=caller, now=NOW, cover_store=SlowCoverStore(0.0)
    )

    run = db.tables["trend_runs"][-1]
    assert run["status"] == "succeeded"
    assert result["stopped_early"] is False
    assert result["saved"] == 4
    assert run.get("error_msg") in (None, ""), "a complete scan carries no note"
    # The saving denominator is the reels actually saved, not the plan's cap.
    assert run["progress_expected"] == 4
    assert run["progress_phase"] == "done"

