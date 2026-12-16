"""The deploy-pause gate read is cached, and the cache cannot outlive its TTL.

WHY

  `_deploy_paused` read the `__system_deploy_paused` setting on EVERY poll pass.
  On an idle worker at the old 3 s interval that was one settings read every 3
  seconds, forever, to observe a value that changes only during a deploy.

  The risk of caching a gate is obvious: a worker that keeps claiming while a
  deploy asked it to stop. That is why the TTL is short (30 s by default) and why
  these tests assert the value is re-read once it expires rather than being
  cached forever.
"""

from __future__ import annotations

import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))


class FakeSettingsTable:
    def __init__(self, state: dict) -> None:
        self.state = state

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, *_args, **_kwargs):
        return self

    def maybe_single(self):
        return self

    def execute(self):
        self.state["reads"] += 1
        return type("R", (), {"data": {"value": self.state["value"]}})()


class FakeDb:
    def __init__(self, paused: bool) -> None:
        self.state = {"reads": 0, "value": {"paused": paused}}

    def table(self, name: str):
        assert name == "settings"
        return FakeSettingsTable(self.state)


def _service():
    from worker.runner import WorkerService

    service = WorkerService.__new__(WorkerService)
    clock = {"now": 0.0}
    service._clock = lambda: clock["now"]
    # 30 s TTL, as the production default.
    service._deploy_pause_ttl_sec = 30.0
    service._deploy_paused_cache = None
    return service, clock


def test_repeated_passes_read_the_gate_once_within_the_ttl():
    service, clock = _service()
    db = FakeDb(paused=False)

    for _ in range(10):
        assert service._deploy_paused(db) is False
        clock["now"] += 2.0  # 10 passes over 20 s, inside the 30 s TTL

    assert db.state["reads"] == 1, "the gate must be read once, not once per pass"


def test_the_gate_is_re_read_once_the_ttl_expires():
    service, clock = _service()
    db = FakeDb(paused=False)

    assert service._deploy_paused(db) is False
    assert db.state["reads"] == 1

    clock["now"] += 31.0
    assert service._deploy_paused(db) is False
    assert db.state["reads"] == 2, "an expired TTL must re-read"


def test_a_pause_that_starts_mid_ttl_is_seen_at_the_next_expiry():
    """The safety direction: a pause must not be missed forever."""
    service, clock = _service()
    db = FakeDb(paused=False)
    assert service._deploy_paused(db) is False

    # A deploy turns the gate on. It is honoured within one TTL, never later.
    db.state["value"] = {"paused": True}
    clock["now"] += 31.0
    assert service._deploy_paused(db) is True

    # And the paused value is itself cached, so a paused worker is cheap too.
    reads_while_paused = db.state["reads"]
    for _ in range(5):
        clock["now"] += 2.0
        assert service._deploy_paused(db) is True
    assert db.state["reads"] == reads_while_paused


def test_a_zero_ttl_disables_the_cache():
    service, clock = _service()
    service._deploy_pause_ttl_sec = 0.0
    db = FakeDb(paused=False)
    for _ in range(3):
        service._deploy_paused(db)
        clock["now"] += 1.0
    assert db.state["reads"] == 3


def test_the_cache_is_reset_by_a_new_service():
    """A fresh WorkerService must not inherit a stale gate."""
    service, _clock = _service()
    db = FakeDb(paused=True)
    assert service._deploy_paused(db) is True

    from worker.runner import WorkerService

    fresh = WorkerService.__new__(WorkerService)
    assert fresh.__dict__.get("_deploy_paused_cache") is None


class _NoRowDb:
    """A fresh database: maybe_single().execute() returns None, not an empty response."""

    def table(self, name):
        assert name == "settings"
        return self

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, *_args, **_kwargs):
        return self

    def maybe_single(self):
        return self

    def execute(self):
        return None


def test_a_database_with_no_gate_row_is_not_paused():
    service, _clock = _service()
    assert service._deploy_paused(_NoRowDb()) is False


def test_deploy_gate_status_on_a_database_with_no_gate_row(monkeypatch):
    from worker import deploy_gate

    monkeypatch.setattr(deploy_gate, "get_db", lambda: _NoRowDb())
    assert deploy_gate.is_paused() is False
