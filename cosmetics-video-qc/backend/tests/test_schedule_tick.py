from datetime import datetime, timezone
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from competitors import schedule_tick

SHARED_CASES = json.loads(
    (Path(__file__).resolve().parents[2] / "shared" / "schedule_due_cases.json").read_text(encoding="utf-8")
)


NOW = datetime(2026, 11, 15, 3, 0, tzinfo=timezone.utc)       # Sunday, 08:30 Sri Lanka
NEXT_SUNDAY = datetime(2026, 11, 22, 3, 0, tzinfo=timezone.utc)
TUESDAY = datetime(2026, 11, 17, 3, 0, tzinfo=timezone.utc)


class FakeQuery:
    def __init__(self, db, table):
        self.db = db
        self.table = table
        self.operation = None
        self.payload = None
        self.key = None
        self.statuses = None

    def select(self, *_args):
        self.operation = "select"
        return self

    def eq(self, column, value):
        if column == "key":
            self.key = value
            self.db.settings_keys_read.append(value)
        return self

    def in_(self, column, values):
        if column == "status":
            self.statuses = set(values)
        return self

    def maybe_single(self):
        return self

    def insert(self, payload):
        self.operation = "insert"
        self.payload = payload
        return self

    def upsert(self, payload, on_conflict=None):
        self.operation = "upsert"
        self.payload = payload
        self.db.upserts.append((self.table, payload))
        return self

    def execute(self):
        if self.operation == "select":
            if self.table == "settings":
                if self.db.settings_error is not None:
                    raise self.db.settings_error
                if self.db.settings_value is None:
                    return SimpleNamespace(data=None)
                return SimpleNamespace(data={"value": self.db.settings_value})
            if self.table == "scraper_runs":
                rows = self.db.scraper_runs
                if self.statuses is not None:
                    rows = [row for row in rows if row.get("status") in self.statuses]
                return SimpleNamespace(data=rows)
            raise AssertionError(f"unexpected select table {self.table!r}")
        if self.operation == "insert":
            self.db.inserts.append((self.table, self.payload))
            return SimpleNamespace(data=[self.payload])
        if self.operation == "upsert":
            if self.table == "settings":
                self.db.settings_value = self.payload["value"]
            return SimpleNamespace(data=[])
        raise AssertionError(f"unexpected operation {self.operation!r}")


class FakeDb:
    def __init__(self, settings_value=None, settings_error=None, scraper_runs=None):
        self.settings_value = settings_value
        self.settings_error = settings_error
        self.scraper_runs = scraper_runs or []
        self.settings_keys_read = []
        self.inserts = []
        self.upserts = []

    def table(self, name):
        return FakeQuery(self, name)


def _settings(**overrides):
    value = {
        "enabled": True,
        "weekday": 0,
        "scan_organic": True,
        "scan_ads": False,
        "scan_profiles": False,
        "days": 7,
        "last_enqueued_at": None,
        "last_ads_enqueued_at": None,
        "last_profiles_enqueued_at": None,
    }
    value.update(overrides)
    return value


def test_no_saved_schedule_enqueues_nothing():
    db = FakeDb(settings_value=None)
    assert schedule_tick.tick(db, now=NOW) == 0
    assert db.inserts == []


def test_disabled_schedule_enqueues_nothing():
    db = FakeDb(_settings(enabled=False, last_enqueued_at=None))
    assert schedule_tick.tick(db, now=NOW) == 0
    assert db.inserts == []


def test_environment_variables_never_enable_a_missing_schedule(monkeypatch):
    monkeypatch.setenv("COMPETITOR_SCHEDULE_WEEKDAY", "0")
    monkeypatch.setenv("COMPETITOR_SCHEDULE_HOUR", "3")
    db = FakeDb(settings_value=None)
    assert schedule_tick.tick(db, now=NOW) == 0
    assert db.inserts == []


def test_saving_on_a_non_weekday_does_not_fire_at_the_next_check():
    # Saved on Tuesday for Sunday. Tuesday's check must not enqueue.
    saved = _settings(last_enqueued_at=TUESDAY.isoformat())
    db = FakeDb(saved)
    assert schedule_tick.tick(db, now=TUESDAY) == 0
    assert db.inserts == []
    # The next real Sunday slot does fire.
    assert schedule_tick.tick(db, now=NEXT_SUNDAY) == 1


def test_saving_on_the_weekday_does_not_fire_the_same_day():
    saved = _settings(last_enqueued_at=NOW.isoformat())
    db = FakeDb(saved)
    assert schedule_tick.tick(db, now=NOW) == 0
    assert db.inserts == []
    assert schedule_tick.tick(db, now=NEXT_SUNDAY) == 1


def test_the_next_real_slot_enqueues_exactly_once():
    db = FakeDb(_settings(last_enqueued_at="2026-11-08T03:00:00+00:00"))
    assert schedule_tick.tick(db, now=NOW) == 1
    assert schedule_tick.tick(db, now=NOW) == 0
    assert len(db.inserts) == 1
    table, row = db.inserts[0]
    assert table == "scraper_runs"
    assert row["platform"] == "all"
    assert row["run_type"] == "competitor_posts"
    assert row["source"] == "schedule_tick"
    assert row["status"] == "queued"
    assert row["details"] == {
        "days": 7,
        "trigger": "schedule_tick",
        "include_posts": True,
        # W5: the scope key is written both as a column and into details, so an
        # older build that only reads details still sees the same unit of work.
        "scope_key": "competitor_posts:all:all:7",
    }
    assert row["scope_key"] == "competitor_posts:all:all:7"
    assert db.settings_value["last_enqueued_at"] == NOW.isoformat()


def test_ads_only_enqueues_one_ads_run_without_posts():
    db = FakeDb(_settings(scan_organic=False, scan_ads=True))
    assert schedule_tick.tick(db, now=NOW) == 1
    row = db.inserts[0][1]
    assert row["run_type"] == "competitor_ads"
    assert row["details"]["include_posts"] is False
    assert db.settings_value["last_ads_enqueued_at"] == NOW.isoformat()
    assert db.settings_value["last_enqueued_at"] is None


def test_organic_and_ads_share_one_run_and_mark_both_slots():
    db = FakeDb(_settings(scan_organic=True, scan_ads=True))
    assert schedule_tick.tick(db, now=NOW) == 1
    assert len(db.inserts) == 1
    row = db.inserts[0][1]
    assert row["run_type"] == "competitor_ads"
    assert row["details"]["include_posts"] is True
    assert db.settings_value["last_enqueued_at"] == NOW.isoformat()
    assert db.settings_value["last_ads_enqueued_at"] == NOW.isoformat()


def test_ads_due_after_organic_does_not_rescan_posts():
    db = FakeDb(_settings(
        scan_organic=True,
        scan_ads=True,
        last_enqueued_at=NOW.isoformat(),
        last_ads_enqueued_at=None,
    ))
    assert schedule_tick.tick(db, now=NOW) == 1
    row = db.inserts[0][1]
    assert row["run_type"] == "competitor_ads"
    assert row["details"]["include_posts"] is False


def test_a_queued_run_of_the_same_work_is_skipped():
    db = FakeDb(
        _settings(scan_ads=True),
        scraper_runs=[{"id": "run-1", "run_type": "competitor_ads", "status": "queued"}],
    )
    assert schedule_tick.tick(db, now=NOW) == 0
    assert db.inserts == []


def test_a_running_organic_run_blocks_a_combined_ads_run():
    db = FakeDb(
        _settings(scan_organic=True, scan_ads=True),
        scraper_runs=[{"id": "run-1", "run_type": "competitor_posts", "status": "running"}],
    )
    assert schedule_tick.tick(db, now=NOW) == 0
    assert db.inserts == []


def test_settings_read_failure_enqueues_nothing_and_warns(caplog):
    db = FakeDb(settings_error=RuntimeError("database unavailable"))
    with caplog.at_level("WARNING"):
        assert schedule_tick.tick(db, now=NOW) == 0
    assert db.inserts == []
    assert "Could not read competitor_schedule" in caplog.text


def test_enabled_with_an_invalid_weekday_is_disabled():
    db = FakeDb(_settings(weekday="not-a-day"))
    assert schedule_tick.tick(db, now=NOW) == 0
    assert db.inserts == []


@pytest.mark.parametrize("case", SHARED_CASES, ids=[case["name"] for case in SHARED_CASES])
def test_shared_due_cases_cover_scan_profiles(case):
    schedule = schedule_tick._schedule_from_value(case["value"])
    assert schedule is not None
    decision = schedule_tick.profile_decision_for(
        schedule,
        case["value"],
        datetime.fromisoformat(case["now"].replace("Z", "+00:00")),
    )
    assert (decision is not None) is case["profiles_due"]


def test_profiles_due_enqueues_one_profiles_run_and_marks_only_that_slot():
    db = FakeDb(_settings(scan_organic=False, scan_profiles=True))
    assert schedule_tick.tick(db, now=NOW) == 1
    assert len(db.inserts) == 1
    row = db.inserts[0][1]
    assert row["run_type"] == schedule_tick.PROFILES_RUN_TYPE == "competitor_profiles"
    assert row["details"]["include_posts"] is False
    assert db.settings_value["last_profiles_enqueued_at"] == NOW.isoformat()
    assert db.settings_value["last_enqueued_at"] is None
    assert db.settings_value["last_ads_enqueued_at"] is None


def test_profiles_and_organic_due_enqueue_two_runs_in_one_tick():
    db = FakeDb(_settings(scan_profiles=True, scan_organic=True))
    assert schedule_tick.tick(db, now=NOW) == 2
    assert [row["run_type"] for _, row in db.inserts] == ["competitor_posts", "competitor_profiles"]
    assert db.settings_value["last_enqueued_at"] == NOW.isoformat()
    assert db.settings_value["last_profiles_enqueued_at"] == NOW.isoformat()


def test_a_queued_profiles_run_is_skipped_without_blocking_organic():
    db = FakeDb(
        _settings(scan_profiles=True, scan_organic=True),
        scraper_runs=[{"id": "run-p", "run_type": "competitor_profiles", "status": "queued"}],
    )
    assert schedule_tick.tick(db, now=NOW) == 1
    assert [row["run_type"] for _, row in db.inserts] == ["competitor_posts"]


def test_profiles_saved_today_do_not_run_on_the_next_check():
    db = FakeDb(_settings(scan_organic=False, scan_profiles=True, last_profiles_enqueued_at=NOW.isoformat()))
    assert schedule_tick.tick(db, now=NOW) == 0
    assert db.inserts == []


def test_sri_lanka_day_uses_the_fixed_offset():
    key, weekday = schedule_tick.sri_lanka_day(datetime(2026, 11, 15, 19, 0, tzinfo=timezone.utc))
    assert key == "2026-11-16"   # 00:30 Monday in Sri Lanka
    assert weekday == 1
    key, weekday = schedule_tick.sri_lanka_day(datetime(2026, 11, 15, 18, 29, tzinfo=timezone.utc))
    assert key == "2026-11-15"   # 23:59 Sunday in Sri Lanka
    assert weekday == 0


@pytest.mark.parametrize(
    ("weekday", "expected"),
    [
        (0, 0),
        (6, 6),
        ("sun", 0),
        ("sunday", 0),
        ("Sunday", 0),
        (" sun ", 0),
        ("7", None),
        ("", None),
        ("xyz", None),
    ],
)
def test_weekday_forms_use_the_shared_cron_normaliser(weekday, expected):
    schedule = schedule_tick._schedule_from_value(
        {"enabled": True, "weekday": weekday, "scan_organic": True, "scan_ads": False}
    )
    if expected is None:
        assert schedule is None
    else:
        assert schedule.weekday == expected


def test_only_the_competitor_schedule_key_is_read_or_written():
    db = FakeDb(_settings(last_enqueued_at="2026-11-08T03:00:00+00:00"))
    schedule_tick.tick(db, now=NOW)
    assert set(db.settings_keys_read) == {schedule_tick.SETTINGS_KEY}
    assert {payload["key"] for _table, payload in db.upserts} == {schedule_tick.SETTINGS_KEY}
