from types import SimpleNamespace
from unittest.mock import MagicMock

from competitors import ingest_competitor as ingest


def _targets():
    return [
        {"platform": "instagram", "handle": "one", "name": "One", "is_own": False},
        {"platform": "tiktok", "handle": "two", "name": "Two", "is_own": False},
        {"platform": "youtube", "handle": "three", "name": "Three", "is_own": False},
    ]


def _fake_db(existing_details=None):
    table = MagicMock()
    table.select.return_value.eq.return_value.limit.return_value.execute.return_value = SimpleNamespace(
        data=[{"details": existing_details or {}}]
    )
    table.update.return_value.eq.return_value.execute.return_value = SimpleNamespace(data=[{"id": "run-1"}])
    db = MagicMock()
    db.table.return_value = table
    return db, table


def _run(monkeypatch, cancel_side_effect, ingest_side_effect, existing_details=None):
    db, table = _fake_db(existing_details)
    monkeypatch.setattr(ingest, "get_db", lambda: db)
    monkeypatch.setattr(ingest, "_active_targets", _targets)
    monkeypatch.setattr(ingest, "_cancel_requested", MagicMock(side_effect=cancel_side_effect))
    monkeypatch.setattr(ingest, "_ping_account_progress", lambda: None)
    ingest_calls = []
    monkeypatch.setattr(ingest, "ingest_competitor", MagicMock(side_effect=ingest_side_effect(ingest_calls)))
    result = ingest.ingest_all_active_competitors(
        n=1, force=True, batch_run_id="run-1", days=7,
    )
    return result, table, ingest_calls


def _ok(ingest_calls):
    def side_effect(platform, handle, *_args, **_kwargs):
        ingest_calls.append((platform, handle))
        return {"added": 2, "error": None, "skipped": False, "skipped_items": 0, "run_id": f"run-{handle}", "quota_exhausted": False}
    return side_effect


def test_cancel_flag_stops_before_the_next_target_and_keeps_partial_details(monkeypatch):
    result, table, calls = _run(
        monkeypatch,
        cancel_side_effect=[False, True, False],
        ingest_side_effect=_ok,
        existing_details={"days": 7, "cancel_requested": True, "cancel_requested_by": "tester"},
    )
    assert calls == [("instagram", "one")]
    assert result["cancelled"] is True
    assert result["skipped_targets"] == 2
    assert result["posts_added"] == 2
    payload = table.update.call_args.args[0]
    assert payload["status"] == "partial"
    assert payload["details"]["cancelled"] is True
    assert payload["details"]["cancel_requested"] is True
    assert payload["details"]["cancel_requested_by"] == "tester"
    assert len(payload["details"]["per_target"]) == 1


def test_without_a_cancel_flag_all_targets_run(monkeypatch):
    result, table, calls = _run(
        monkeypatch,
        cancel_side_effect=[False, False, False],
        ingest_side_effect=_ok,
        existing_details={"days": 7},
    )
    assert len(calls) == 3
    assert result["cancelled"] is False
    payload = table.update.call_args.args[0]
    assert payload["status"] == "success"
    assert "cancelled" not in payload["details"]
