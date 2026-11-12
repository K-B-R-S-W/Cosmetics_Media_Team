from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from competitors import schedule_tick


NOW = datetime(2026, 11, 15, 3, 0, tzinfo=timezone.utc)


class FakeQuery:
    def __init__(self, db, table):
        self.db = db
        self.table = table
        self.operation = None
        self.payload = None
        self.key = None

    def select(self, *_args):
        self.operation = "select"
        return self

    def eq(self, column, value):
        if column == "key":
            self.key = value
            self.db.settings_keys_read.append(value)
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
            if self.db.settings_error is not None:
                raise self.db.settings_error
            if self.db.settings_value is None:
                return SimpleNamespace(data=None)
            return SimpleNamespace(data={"value": self.db.settings_value})
        if self.operation == "insert":
            self.db.inserts.append((self.table, self.payload))
            return SimpleNamespace(data=[self.payload])
        if self.operation == "upsert":
            if self.table == "settings":
                self.db.settings_value = self.payload["value"]
            return SimpleNamespace(data=[])
        raise AssertionError(f"unexpected operation {self.operation!r}")


class FakeDb:
    def __init__(self, settings_value=None, settings_error=None):
        self.settings_value = settings_value
        self.settings_error = settings_error
        self.settings_keys_read = []
        self.inserts = []
        self.upserts = []

    def table(self, name):
        return FakeQuery(self, name)


def _settings(**overrides):
    value = {"enabled": True, "weekday": 0, "hour": 3, "days": 7, "last_enqueued_at": None}
    value.update(overrides)
    return value


def test_not_due_inserts_nothing():
    db = FakeDb(_settings(last_enqueued_at="2026-11-15T03:00:00+00:00"))
    assert schedule_tick.tick(db, now=NOW) == 0
    assert db.inserts == []


def test_due_inserts_exactly_one_all_active_competitors_row():
    db = FakeDb(_settings(last_enqueued_at="2026-11-08T03:00:00+00:00"))
    assert schedule_tick.tick(db, now=NOW) == 1
    assert len(db.inserts) == 1
    table, row = db.inserts[0]
    assert table == "scraper_runs"
    assert row["platform"] == "all"
    assert row["run_type"] == "competitor_posts"
    assert row["source"] == "schedule_tick"
    assert row["status"] == "queued"
    assert row["details"]["days"] == 7
    assert db.upserts[0][0] == "settings"
    assert db.upserts[0][1]["key"] == schedule_tick.SETTINGS_KEY
    assert db.settings_value["last_enqueued_at"] == NOW.isoformat()


def test_twice_in_the_same_slot_inserts_once():
    db = FakeDb(_settings(last_enqueued_at=None))
    assert schedule_tick.tick(db, now=NOW) == 1
    assert schedule_tick.tick(db, now=NOW) == 0
    assert len(db.inserts) == 1


def test_disabled_schedule_inserts_nothing():
    db = FakeDb(_settings(enabled=False, last_enqueued_at=None))
    assert schedule_tick.tick(db, now=NOW) == 0
    assert db.inserts == []


def test_settings_read_failure_inserts_nothing_and_warns(caplog):
    db = FakeDb(settings_error=RuntimeError("database unavailable"))
    with caplog.at_level("WARNING"):
        assert schedule_tick.tick(db, now=NOW) == 0
    assert db.inserts == []
    assert "Could not read competitor_schedule" in caplog.text


def test_missing_setting_falls_back_to_the_two_environment_variables(monkeypatch):
    monkeypatch.setenv("COMPETITOR_SCHEDULE_WEEKDAY", "0")
    monkeypatch.setenv("COMPETITOR_SCHEDULE_HOUR", "3")
    db = FakeDb(settings_value=None)
    assert schedule_tick.tick(db, now=NOW) == 1
    assert len(db.inserts) == 1


def test_no_setting_and_no_environment_is_disabled(monkeypatch):
    monkeypatch.delenv("COMPETITOR_SCHEDULE_WEEKDAY", raising=False)
    monkeypatch.delenv("COMPETITOR_SCHEDULE_HOUR", raising=False)
    db = FakeDb(settings_value=None)
    assert schedule_tick.tick(db, now=NOW) == 0
    assert db.inserts == []


def test_only_the_competitor_schedule_key_is_read_or_written():
    db = FakeDb(_settings(last_enqueued_at="2026-11-08T03:00:00+00:00"))
    schedule_tick.tick(db, now=NOW)
    assert set(db.settings_keys_read) == {schedule_tick.SETTINGS_KEY}
    assert {payload["key"] for _table, payload in db.upserts} == {schedule_tick.SETTINGS_KEY}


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
        {"enabled": True, "weekday": weekday, "hour": 3}
    )
    if expected is None:
        assert schedule is None
    else:
        assert schedule.weekday == expected
