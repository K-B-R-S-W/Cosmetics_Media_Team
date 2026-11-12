from types import SimpleNamespace
from unittest.mock import MagicMock

from competitors import ingest_competitor as ingest
from competitors.apify_client import is_apify_quota_error


class FakeQuotaError(Exception):
    status_code = 403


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


def _run(monkeypatch, ingest_side_effect, existing_details=None):
    db, table = _fake_db(existing_details)
    monkeypatch.setattr(ingest, "get_db", lambda: db)
    monkeypatch.setattr(ingest, "_active_targets", _targets)
    monkeypatch.setattr(ingest, "_cancel_requested", lambda *_args: False)
    monkeypatch.setattr(ingest, "_ping_account_progress", lambda: None)
    calls = []
    monkeypatch.setattr(ingest, "ingest_competitor", MagicMock(side_effect=ingest_side_effect(calls)))
    result = ingest.ingest_all_active_competitors(n=1, force=True, batch_run_id="run-1", days=7)
    return result, table, calls


def _quota_side_effect(calls):
    def side_effect(platform, handle, *_args, **_kwargs):
        calls.append((platform, handle))
        if len(calls) == 1:
            return {"added": 2, "error": None, "skipped": False, "skipped_items": 0, "run_id": "run-one", "quota_exhausted": False}
        if len(calls) == 2:
            return {
                "added": 0,
                "error": "not enough remaining usage: monthly usage included in the Free plan",
                "skipped": False,
                "skipped_items": 0,
                "run_id": "run-two",
                "quota_exhausted": True,
            }
        raise AssertionError("the third target must not be fetched after the quota stop")
    return side_effect


def _normal_error_side_effect(calls):
    def side_effect(platform, handle, *_args, **_kwargs):
        calls.append((platform, handle))
        if handle == "two":
            return {"added": 0, "error": "temporary fetch error", "skipped": False, "skipped_items": 0, "run_id": "run-two", "quota_exhausted": False}
        return {"added": 1, "error": None, "skipped": False, "skipped_items": 0, "run_id": f"run-{handle}", "quota_exhausted": False}
    return side_effect


def test_the_first_quota_error_stops_the_run_and_records_skipped_targets(monkeypatch):
    result, table, calls = _run(monkeypatch, _quota_side_effect, existing_details={"days": 7})
    assert calls == [("instagram", "one"), ("tiktok", "two")]
    assert result["stopped_reason"] == "apify_credit_exhausted"
    assert result["skipped_targets"] == 1
    assert result["posts_added"] == 2
    payload = table.update.call_args.args[0]
    assert payload["details"]["stopped_reason"] == "apify_credit_exhausted"
    assert payload["details"]["skipped_targets"] == 1
    assert payload["details"]["per_target"][0]["posts_added"] == 2
    table.delete.assert_not_called()


def test_a_normal_error_does_not_stop_the_run(monkeypatch):
    result, table, calls = _run(monkeypatch, _normal_error_side_effect, existing_details={"days": 7})
    assert len(calls) == 3
    assert result["stopped_reason"] is None
    assert result["posts_added"] == 2
    payload = table.update.call_args.args[0]
    assert "stopped_reason" not in payload["details"]
    assert "skipped_targets" not in payload["details"]


def test_is_apify_quota_error_matches_status_and_message():
    assert is_apify_quota_error(FakeQuotaError("monthly usage included in the Free plan")) is True
    assert is_apify_quota_error("not enough remaining usage") is True
    assert is_apify_quota_error("temporary network timeout") is False
    payment_error = FakeQuotaError("payment required")
    payment_error.status_code = 402
    assert is_apify_quota_error(payment_error) is True


def test_ingest_competitor_marks_a_quota_exception(monkeypatch):
    def boom(*_args, **_kwargs):
        raise FakeQuotaError("not enough remaining usage: monthly usage included in the Free plan")

    monkeypatch.setattr("competitors.apify_client.fetch_competitor_posts", boom)
    monkeypatch.setattr(ingest, "_fetch_with_retry", lambda call: call())
    monkeypatch.setattr(ingest, "_is_own_target", lambda *_args: False)
    monkeypatch.setattr(ingest, "_insert_posts_with_history", lambda *_args, **_kwargs: 0)
    monkeypatch.setattr(ingest, "_log_run", lambda *_args, **_kwargs: "run-1")
    monkeypatch.setattr(ingest, "_write_account_snapshot", lambda *_args, **_kwargs: None)
    result = ingest.ingest_competitor("instagram", "spa", n=1, force=True, allow_own=True, days=7)
    assert result["quota_exhausted"] is True
    assert "not enough remaining usage" in result["error"]
