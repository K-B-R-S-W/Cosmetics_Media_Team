import importlib
import sys
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from competitors import scheduler


class FakeEvery:
    def __init__(self):
        self.names = []

    def __getattr__(self, name):
        self.names.append(name)
        return MagicMock()


def _fake_schedule(fake_every):
    return SimpleNamespace(every=lambda: fake_every, run_pending=lambda: None)


def _stop_loop(_seconds):
    raise RuntimeError("stop loop")


def _run_valid(monkeypatch, raw):
    fake_every = FakeEvery()
    monkeypatch.setitem(sys.modules, "schedule", _fake_schedule(fake_every))
    monkeypatch.setattr(scheduler, "COMPETITOR_SCHEDULE_WEEKDAY", raw)
    monkeypatch.setattr(scheduler, "COMPETITOR_SCHEDULER_RUN_ON_START", False)
    monkeypatch.setattr(scheduler.time, "sleep", _stop_loop)
    with pytest.raises(RuntimeError, match="stop loop"):
        scheduler.main()
    return fake_every.names


def _run_invalid(monkeypatch, raw):
    fake_every = FakeEvery()
    monkeypatch.setitem(sys.modules, "schedule", _fake_schedule(fake_every))
    monkeypatch.setattr(scheduler, "COMPETITOR_SCHEDULE_WEEKDAY", raw)
    return scheduler.main(), fake_every.names


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("0", "sunday"),
        ("6", "saturday"),
        ("sun", "sunday"),
        ("sunday", "sunday"),
        ("Sunday", "sunday"),
        (" sun ", "sunday"),
    ],
)
def test_known_weekday_forms_schedule_the_same_day(monkeypatch, raw, expected):
    assert _run_valid(monkeypatch, raw) == [expected]


def test_full_lowercase_names_behave_exactly_as_before(monkeypatch):
    for name in ("sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"):
        assert _run_valid(monkeypatch, name) == [name]


@pytest.mark.parametrize("raw", ["7", "", "xyz"])
def test_unknown_weekdays_disable_the_schedule_without_crashing(monkeypatch, caplog, raw):
    with caplog.at_level("ERROR"):
        code, names = _run_invalid(monkeypatch, raw)
    assert code == 1
    assert names == []
    assert "COMPETITOR_SCHEDULE_WEEKDAY" in caplog.text
    assert "disabled" in caplog.text


def test_unset_weekday_keeps_sunday_as_the_default(monkeypatch):
    monkeypatch.delenv("COMPETITOR_SCHEDULE_WEEKDAY", raising=False)
    importlib.reload(scheduler)
    assert scheduler.COMPETITOR_SCHEDULE_WEEKDAY == "sunday"
    assert _run_valid(monkeypatch, scheduler.COMPETITOR_SCHEDULE_WEEKDAY) == ["sunday"]
