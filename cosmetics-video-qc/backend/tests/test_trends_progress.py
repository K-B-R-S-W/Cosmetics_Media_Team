"""Trends scan progress: the pure mapping, the throttled writer, and the fail-safes.

Three contracts are pinned here, because each one is a way the progress UI can lie
or a way a scan can be broken by its own bookkeeping:

1. ``progress_percent`` uses real numbers only. A phase with no numerator returns
   ``None`` so the page renders an indeterminate bar instead of a fake percentage.
2. The writer disables itself on a missing-column error and the scan STILL
   COMPLETES (migration 054 may not be applied when the worker deploys).
3. No progress write happens once the run is no longer running: the terminal value
   travels in the same update that closes the row, and the writer is closed.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from trends import apify_scan
from trends.constants import (
    PROGRESS_COLLECTING_CEILING,
    PROGRESS_DONE_PERCENT,
    PROGRESS_SAVING_PERCENT,
    PROGRESS_SCORING_PERCENT,
)
from trends.progress import (
    PHASE_COLLECTING,
    PHASE_DONE,
    PHASE_SAVING,
    PHASE_SCORING,
    PHASE_STARTING,
    ScanProgress,
    looks_like_missing_column,
    progress_percent,
)
from trends.worker import run_scan_job

NOW = datetime(2026, 12, 2, 9, 0, tzinfo=timezone.utc)


# --------------------------------------------------------------------------- #
# 1. The pure mapping.                                                        #
# --------------------------------------------------------------------------- #
def test_a_phase_with_no_real_number_has_no_percentage():
    # "starting" has spent nothing and counted nothing: never a made-up 0%.
    assert progress_percent(PHASE_STARTING) is None
    assert progress_percent(None) is None
    assert progress_percent("") is None
    assert progress_percent("something_else") is None


def test_collecting_maps_the_real_count_onto_the_band_and_caps_it():
    assert progress_percent(PHASE_COLLECTING, items=0, expected=120) == 0
    assert progress_percent(PHASE_COLLECTING, items=30, expected=120) == 20
    assert progress_percent(PHASE_COLLECTING, items=60, expected=120) == 40
    assert progress_percent(PHASE_COLLECTING, items=120, expected=120) == PROGRESS_COLLECTING_CEILING
    # The actor may legitimately over-deliver, and the cap must hold.
    assert progress_percent(PHASE_COLLECTING, items=999, expected=120) == PROGRESS_COLLECTING_CEILING


def test_collecting_never_returns_a_percentage_without_a_real_denominator():
    # No expected cap (plan not built yet) or a zero one: indeterminate, not 0/0.
    assert progress_percent(PHASE_COLLECTING, items=10, expected=0) is None
    assert progress_percent(PHASE_COLLECTING, items=10, expected=None) is None
    assert progress_percent(PHASE_COLLECTING, items=None, expected=120) is None
    assert progress_percent(PHASE_COLLECTING, items="n/a", expected=120) is None
    # A negative count is not a measurement.
    assert progress_percent(PHASE_COLLECTING, items=-5, expected=120) is None


def test_the_fixed_phases_are_the_documented_steps():
    assert progress_percent(PHASE_SCORING) == PROGRESS_SCORING_PERCENT == 80
    assert progress_percent(PHASE_SAVING) == PROGRESS_SAVING_PERCENT == 90
    assert progress_percent(PHASE_DONE) == PROGRESS_DONE_PERCENT == 100
    # Collecting can never reach the scoring band, so the bar cannot jump backwards.
    assert PROGRESS_COLLECTING_CEILING <= PROGRESS_SCORING_PERCENT
    assert PROGRESS_SCORING_PERCENT <= PROGRESS_SAVING_PERCENT <= PROGRESS_DONE_PERCENT


# --------------------------------------------------------------------------- #
# 2. The writer is best-effort and throttled.                                 #
# --------------------------------------------------------------------------- #
class _RecordingDb:
    """A tiny fake that records every update, or raises a chosen error."""

    def __init__(self, error: BaseException | None = None):
        self.updates: list[dict] = []
        self.error = error
        self.tables: list[str] = []

    def table(self, name):
        self.tables.append(name)
        return _RecordingQuery(self)


class _RecordingQuery:
    def __init__(self, db):
        self.db = db
        self.patch = None
        self.filters = []

    def update(self, patch):
        self.patch = patch
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def execute(self):
        if self.db.error is not None:
            raise self.db.error
        self.db.updates.append(dict(self.patch or {}))
        return type("R", (), {"data": [dict(self.patch or {})]})()


def test_a_write_is_throttled_to_one_per_interval_but_a_phase_change_always_writes():
    clock = {"now": 1000.0}
    db = _RecordingDb()
    writer = ScanProgress(db, "run-1", expected=120, interval_sec=3, clock=lambda: clock["now"])

    writer.update(PHASE_COLLECTING, items=10)
    assert len(db.updates) == 1
    assert db.updates[0]["progress_phase"] == PHASE_COLLECTING
    assert db.updates[0]["progress_items"] == 10
    assert db.updates[0]["progress_expected"] == 120

    # A changed count inside the interval is dropped (it is not lost: the latest
    # value is what the next allowed write carries).
    clock["now"] += 1
    writer.update(PHASE_COLLECTING, items=11)
    assert len(db.updates) == 1

    # Once the interval has passed, the newest value goes through: the last WRITTEN
    # count was 10, so 11 is genuinely new.
    clock["now"] += 5
    writer.update(PHASE_COLLECTING, items=11)
    assert len(db.updates) == 2
    assert db.updates[1]["progress_items"] == 11

    # The same value again, after the interval: nothing changed, so no write.
    clock["now"] += 5
    writer.update(PHASE_COLLECTING, items=11)
    assert len(db.updates) == 2

    # A real change after the interval goes through.
    editor = clock["now"]
    writer.update(PHASE_COLLECTING, items=40)
    assert len(db.updates) == 3
    assert db.updates[2]["progress_items"] == 40
    assert clock["now"] == editor

    # A phase change is never dropped by the throttle.
    clock["now"] += 0.1
    writer.update(PHASE_SCORING)
    assert len(db.updates) == 4
    assert db.updates[3]["progress_phase"] == PHASE_SCORING


def test_the_writer_never_raises_even_when_the_database_fails():
    writer = ScanProgress(_RecordingDb(error=RuntimeError("network down")), "run-1", expected=10)
    writer.update(PHASE_STARTING)  # must not raise
    writer.update(PHASE_COLLECTING, items=3)  # must not raise
    assert writer.disabled is False, "a transient failure must not disable the writer"


def test_a_missing_column_disables_the_writer_once_and_stays_silent():
    error = RuntimeError(
        "Could not find the 'progress_phase' column of 'trend_runs' in the schema cache"
    )
    db = _RecordingDb(error=error)
    writer = ScanProgress(db, "run-1", expected=120)

    writer.update(PHASE_STARTING)
    assert writer.disabled is True

    # Every later call is a no-op: no more table access at all.
    calls = len(db.tables)
    writer.update(PHASE_COLLECTING, items=10)
    writer.update(PHASE_SCORING)
    assert len(db.tables) == calls
    assert db.updates == []


def test_missing_column_detection_is_specific():
    assert looks_like_missing_column(
        RuntimeError("column \"progress_phase\" does not exist")
    ) is True
    assert looks_like_missing_column(
        RuntimeError("PGRST204 Could not find the 'progress_phase' column")
    ) is True
    # A transient error that happens to mention the table is NOT a missing column.
    assert looks_like_missing_column(RuntimeError("trend_runs is temporarily unavailable")) is False
    assert looks_like_missing_column(RuntimeError("connection reset")) is False


def test_nothing_is_written_after_close():
    db = _RecordingDb()
    writer = ScanProgress(db, "run-1", expected=10)
    writer.update(PHASE_SAVING)
    assert len(db.updates) == 1

    writer.close()
    writer.update(PHASE_DONE, force=True)
    assert len(db.updates) == 1, "a closed writer must never write again"


# --------------------------------------------------------------------------- #
# 3. The scan itself: fake db + fake actor, no network, no spend.              #
# --------------------------------------------------------------------------- #
class FakeQuery:
    def __init__(self, db, table):
        self.db = db
        self.table_name = table
        self.op = "select"
        self.payload = None
        self.filters = []
        self.row_limit = None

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
        self.filters.append(("eq", column, value))
        return self

    def in_(self, column, values):
        self.filters.append(("in", column, list(values)))
        return self

    def lt(self, column, value):
        self.filters.append(("lt", column, value))
        return self

    def order(self, *args, **kwargs):
        return self

    def limit(self, value):
        self.row_limit = value
        return self

    def execute(self):
        rows = self.db.tables.setdefault(self.table_name, [])
        if self.op == "insert":
            row = {"id": f"id-{len(rows) + 1}", **self.payload}
            rows.append(row)
            return type("R", (), {"data": [row]})()
        matched = list(rows)
        for kind, column, value in self.filters:
            if kind == "eq":
                matched = [row for row in matched if row.get(column) == value]
            elif kind == "in":
                matched = [row for row in matched if row.get(column) in value]
            elif kind == "lt":
                matched = [row for row in matched if str(row.get(column) or "") < str(value)]
        if self.op == "update":
            if self.db.fail_progress_updates and "progress_phase" in (self.payload or {}):
                raise RuntimeError(
                    "Could not find the 'progress_phase' column of 'trend_runs' in the schema cache"
                )
            for row in matched:
                row.update(self.payload)
            return type("R", (), {"data": matched})()
        if self.row_limit is not None:
            matched = matched[: self.row_limit]
        return type("R", (), {"data": matched})()


class FakeDb:
    def __init__(self, *, fail_progress_updates=False):
        self.tables = {"trend_seeds": [], "trend_runs": [], "trend_items": []}
        self.fail_progress_updates = fail_progress_updates
        # Every update payload, in order, so "no write after the run stopped" is
        # asserted on the real sequence rather than on a single value.
        self.run_updates: list[dict] = []

    def table(self, name):
        query = FakeQuery(self, name)
        if name == "trend_runs":
            original_execute = query.execute

            def execute():
                result = original_execute()
                if query.op == "update" and query.payload:
                    self.run_updates.append(dict(query.payload))
                return result

            query.execute = execute
        return query


def _seed(db, term="skincare meme"):
    db.tables["trend_seeds"].append({"id": 1, "term": term, "kind": "search", "is_active": True})


def _raw_item(video_id="v1", views=50000):
    return {
        "id": video_id,
        "text": "a caption",
        "textLanguage": "en",
        "createTimeISO": (NOW - timedelta(days=2)).isoformat(),
        "isAd": False,
        "isSlideshow": False,
        "authorMeta": {"nickName": "creator", "fans": 1000},
        "videoMeta": {"coverUrl": None, "duration": 10},
        "webVideoUrl": f"https://www.tiktok.com/@c/video/{video_id}",
        "playCount": views,
        "diggCount": 10,
        "shareCount": 100,
        "collectCount": 5,
        "commentCount": 1,
        "searchQuery": "skincare meme",
    }


def _caller(payload, meta):
    meta["cost_usd"] = 0.006
    return [_raw_item()]


def test_the_scan_completes_when_the_progress_columns_are_missing():
    """(a) Migration 054 not applied: the writer disables itself, the scan succeeds."""
    db = FakeDb(fail_progress_updates=True)
    _seed(db)

    result = run_scan_job(db, caller=_caller, now=NOW, cover_store=lambda *_: None)

    assert result["kept"] == 1
    run = db.tables["trend_runs"][-1]
    assert run["status"] == "succeeded"
    # No progress column was ever set, because every such write was refused.
    assert "progress_phase" not in run


def test_progress_is_written_while_running_and_the_terminal_value_rides_the_close():
    """(b) No progress write happens once the run is no longer running."""
    db = FakeDb()
    _seed(db)

    run_scan_job(db, caller=_caller, now=NOW, cover_store=lambda *_: None)

    phases = [patch.get("progress_phase") for patch in db.run_updates]
    # At least one live phase was recorded before the close.
    assert PHASE_STARTING in phases
    assert PHASE_SAVING in phases

    # The LAST update is the one that closes the run, and the terminal phase is IN
    # it: there is no separate progress write after status leaves "running".
    last = db.run_updates[-1]
    assert last["status"] == "succeeded"
    assert last["progress_phase"] == PHASE_DONE
    # And every earlier progress write happened while the row was still running.
    for patch in db.run_updates[:-1]:
        if "progress_phase" in patch:
            assert "status" not in patch, "a progress write must not change the status"


def test_a_failed_scan_writes_no_progress_after_the_failure_is_recorded():
    db = FakeDb()
    _seed(db)

    def boom(payload, meta):
        raise RuntimeError("actor exploded")

    with pytest.raises(RuntimeError):
        run_scan_job(db, caller=boom, now=NOW, cover_store=lambda *_: None)

    last = db.run_updates[-1]
    assert last["status"] == "failed"
    # The failing close carries no progress phase: the writer was closed first, so
    # nothing can report "saving" on a dead run.
    assert "progress_phase" not in last


def test_run_scan_reports_collecting_with_the_real_count_then_scoring():
    plan = apify_scan.build_plan(
        ["a"], results_per_seed=10, results_cap=10, spend_cap_usd=1.0, cost_per_result_usd=0.006
    )
    seen: list[tuple[str, object]] = []

    def on_phase(phase, items=None):
        seen.append((phase, items))

    items = [_raw_item("v1"), _raw_item("v2")]

    def caller(payload, meta):
        # The production caller reports the count as the dataset grows.
        on_phase(PHASE_COLLECTING, items=2)
        return items

    result = apify_scan.run_scan(plan, caller=caller, on_phase=on_phase)

    assert len(result["items"]) == 2
    assert (PHASE_COLLECTING, 2) in seen
    assert seen[-1] == (PHASE_SCORING, None), "scoring is reported once the items are in hand"


def test_a_progress_callback_that_raises_cannot_break_the_scan():
    plan = apify_scan.build_plan(
        ["a"], results_per_seed=10, results_cap=10, spend_cap_usd=1.0, cost_per_result_usd=0.006
    )

    def on_phase(phase, items=None):
        raise RuntimeError("progress store down")

    result = apify_scan.run_scan(plan, caller=_caller, on_phase=on_phase)
    assert len(result["items"]) == 1
    assert result["run_meta"]["items"] == 1


# --------------------------------------------------------------------------- #
# 4. The start+poll caller: terminal status before the dataset read.           #
# --------------------------------------------------------------------------- #
class _FakeRun:
    def __init__(self, status, *, run_id="run-1", dataset="ds-1", cost=0.0, message=None):
        self.id = run_id
        self.default_dataset_id = dataset
        self.status = status
        self.status_message = message
        self.usage_total_usd = cost
        self.charged_event_counts = None
        self.pricing_info = None


class _FakeRunClient:
    def __init__(self, statuses):
        self.statuses = list(statuses)
        self.calls = 0

    def get(self):
        index = min(self.calls, len(self.statuses) - 1)
        self.calls += 1
        return self.statuses[index]

    def abort(self):
        self.aborted = True


class _FakeDataset:
    def __init__(self, count, items):
        self.item_count = count
        self._items = items
        self.iterated_before_terminal = None

    def get(self):
        return self

    def iterate_items(self):
        return iter(self._items)


class _FakeActor:
    def __init__(self, run):
        self._run = run
        self.started = 0

    def start(self, run_input=None):
        self.started += 1
        return self._run

    def call(self, **kwargs):  # pragma: no cover - proves the old path is not used
        raise AssertionError("the progress path must not use the blocking call()")


class _FakeClient:
    def __init__(self, run, statuses, count, items):
        self._actor = _FakeActor(run)
        self._run_client = _FakeRunClient(statuses)
        self._dataset = _FakeDataset(count, items)

    def actor(self, _actor_id):
        return self._actor

    def run(self, _run_id):
        return self._run_client

    def dataset(self, _dataset_id):
        return self._dataset


@pytest.fixture()
def fast_poll(monkeypatch):
    """No real sleeping and no token lookup; the client is injected per test.

    Nothing production-only is added for the tests: the existing
    ``_get_client_for_token`` seam is patched, exactly as ``test_apify_timeouts.py``
    does for the blocking caller.
    """
    import competitors.apify_client as ac

    monkeypatch.setattr(ac._time, "sleep", lambda _seconds: None)
    monkeypatch.setattr(ac, "_get_tokens", lambda workload: ("t1", ""))

    holder: dict = {}

    def fake_client(_token):
        return holder["client"]

    monkeypatch.setattr(ac, "_get_client_for_token", fake_client)
    return ac, holder


def test_the_progress_caller_waits_for_a_terminal_status_before_reading_the_dataset(fast_poll):
    ac, holder = fast_poll
    run = _FakeRun("RUNNING")
    # The poll returns the SAME run object with a status that only becomes terminal
    # on the third read: the dataset must not be touched before then.
    statuses = [
        _FakeRun("RUNNING"),
        _FakeRun("RUNNING"),
        _FakeRun("SUCCEEDED", cost=0.0123),
    ]
    client = _FakeClient(run, statuses, count=2, items=[{"id": "1"}, {"id": "2"}])
    holder["client"] = client
    counts: list[int] = []
    meta: dict = {}

    items = ac._call_actor_with_progress(
        "trends",
        "clockworks/tiktok-scraper",
        {"searchQueries": ["a"]},
        meta,
        poll_interval_sec=0,
        run_deadline_sec=5,
        on_progress=counts.append,
    )

    assert len(items) == 2
    assert meta["items"] == 2
    assert meta["slot"] == "Slot 1"
    assert meta["run_id"] == "run-1"
    # The cost comes from the FINAL run detail.
    assert meta["cost_usd"] == 0.0123
    # The real dataset counts were reported while the run was still going.
    assert counts[:2] == [2, 2]
    # The dataset was iterated only after the terminal read.
    assert client._run_client.calls >= 3


def test_a_run_that_never_finishes_is_aborted_and_raises_a_stall(fast_poll, monkeypatch):
    ac, holder = fast_poll
    clock = {"now": 0.0}
    # A monotonic clock the poll cannot outrun: every read advances past the deadline.
    monkeypatch.setattr(
        ac._time,
        "monotonic",
        lambda: clock.__setitem__("now", clock["now"] + 50) or clock["now"],
    )

    run = _FakeRun("RUNNING")
    # Always RUNNING: the deadline is the only exit.
    client = _FakeClient(run, [_FakeRun("RUNNING")], count=0, items=[])
    holder["client"] = client

    with pytest.raises(ac.ApifyStallError) as excinfo:
        ac._call_actor_with_progress(
            "trends",
            "clockworks/tiktok-scraper",
            {},
            {},
            poll_interval_sec=0,
            run_deadline_sec=1,
        )
    assert excinfo.value.phase == "run-poll"
    assert client._run_client.aborted is True, "a stalled run must be aborted, not abandoned"


def test_a_terminal_failure_is_never_stored_as_a_successful_scan(fast_poll):
    ac, holder = fast_poll
    run = _FakeRun("FAILED", message="the actor crashed")
    client = _FakeClient(run, [_FakeRun("FAILED", message="the actor crashed")], count=3, items=[{"id": "1"}])
    holder["client"] = client

    with pytest.raises(RuntimeError) as excinfo:
        ac._call_actor_with_progress(
            "trends",
            "clockworks/tiktok-scraper",
            {},
            {},
            poll_interval_sec=0,
            run_deadline_sec=5,
        )
    assert "FAILED" in str(excinfo.value)
    assert "the actor crashed" in str(excinfo.value)
