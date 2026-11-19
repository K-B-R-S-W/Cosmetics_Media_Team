from __future__ import annotations

import logging
from types import SimpleNamespace
from unittest.mock import MagicMock

import httpx
import pytest
from postgrest.exceptions import APIError

from db.resilience import is_transient_error, with_retries
from worker.runner import WorkerService


def test_transient_error_retries_resets_and_then_succeeds():
    calls = []
    resets = []
    sleeps = []

    class Client:
        pass

    def operation(_client):
        calls.append(1)
        if len(calls) < 3:
            raise httpx.RemoteProtocolError("server disconnected")
        return "ok"

    result = with_retries(
        operation,
        get_client=Client,
        reset_client=lambda: resets.append(1),
        sleep=lambda delay: sleeps.append(delay),
        rng=lambda: 0.5,
    )
    assert result == "ok"
    assert len(calls) == 3
    assert len(resets) == 2
    assert sleeps == [0.5, 1.0]


def test_exhaustion_reraises_the_last_transient_error():
    calls = 0

    def operation(_client):
        nonlocal calls
        calls += 1
        raise httpx.ReadError("read failed")

    with pytest.raises(httpx.ReadError):
        with_retries(
            operation,
            attempts=4,
            get_client=lambda: object(),
            reset_client=lambda: None,
            sleep=lambda _delay: None,
        )
    assert calls == 4


def test_4xx_api_error_is_not_retried():
    calls = 0
    resets = 0

    def operation(_client):
        nonlocal calls
        calls += 1
        raise APIError({"code": "PGRST301", "message": "bad request"})

    with pytest.raises(APIError):
        with_retries(
            operation,
            get_client=lambda: object(),
            reset_client=lambda: None,
            sleep=lambda _delay: None,
        )
    assert calls == 1
    assert resets == 0


def test_5xx_api_error_is_retried():
    calls = 0

    def operation(_client):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise APIError({"code": 503, "message": "unavailable"})
        return "ok"

    assert with_retries(
        operation,
        get_client=lambda: object(),
        reset_client=lambda: None,
        sleep=lambda _delay: None,
    ) == "ok"
    assert calls == 2


def test_retry_logs_never_include_the_url_or_secret(caplog):
    def operation(_client):
        raise httpx.RemoteProtocolError(
            "https://supabase.example/rest/v1 Authorization: Bearer super-secret-token"
        )

    with caplog.at_level(logging.WARNING, logger="db.resilience"):
        with pytest.raises(httpx.RemoteProtocolError):
            with_retries(
                operation,
                attempts=2,
                get_client=lambda: object(),
                reset_client=lambda: None,
                sleep=lambda _delay: None,
            )
    text = caplog.text
    assert "RemoteProtocolError" in text
    assert "attempt 1/2" in text
    assert "supabase.example" not in text
    assert "super-secret-token" not in text
    assert "Authorization" not in text


def test_startup_recovery_exhaustion_is_swallowed_and_loop_can_continue():
    service = WorkerService.__new__(WorkerService)
    service._interrupted_checks_recovered = False
    service._retry_db = MagicMock(side_effect=httpx.ConnectError("down"))
    sentinel = object()
    assert service._startup_recovery(sentinel) is sentinel
    assert service._interrupted_checks_recovered is False


def test_interrupted_check_recovery_retries_until_it_succeeds_once(monkeypatch):
    from db import client as db_client

    service = WorkerService.__new__(WorkerService)
    service._interrupted_checks_recovered = False
    attempts = []
    db = object()

    def retry(operation):
        attempts.append(1)
        if len(attempts) == 1:
            raise httpx.ConnectError("down")
        return None

    service._retry_db = retry
    monkeypatch.setattr(db_client, "get_db", lambda: db)

    assert service._maybe_recover_interrupted_checks(db) is db
    assert service._interrupted_checks_recovered is False
    assert len(attempts) == 1
    assert service._maybe_recover_interrupted_checks(db) is db
    assert service._interrupted_checks_recovered is True
    assert len(attempts) == 2
    assert service._maybe_recover_interrupted_checks(db) is db
    assert len(attempts) == 2, "startup-only recovery must not run again"


def test_ten_minute_continuous_transient_failure_predicate():
    service = WorkerService.__new__(WorkerService)
    now = [1000.0]
    service._clock = lambda: now[0]
    service._db_failure_since = None

    assert service._note_db_failure(httpx.ConnectError("blip")) is False
    now[0] += 599
    assert service._note_db_failure(httpx.ConnectError("still down")) is False
    now[0] += 1
    assert service._note_db_failure(httpx.ConnectError("still down")) is True

    service._db_ok()
    assert service._note_db_failure(httpx.ConnectError("new blip")) is False


def test_run_daemon_exits_with_code_1_after_ten_minutes_of_db_failure(monkeypatch):
    from db import client as db_client

    service = WorkerService.__new__(WorkerService)
    service._mark_poll = MagicMock()
    service._ping_heartbeat = MagicMock()
    service.heartbeat_monitor = MagicMock()
    service._startup_recovery = lambda db: db
    service._maybe_recover_interrupted_checks = lambda db: db
    service.claim_manager = SimpleNamespace(worker_id="test-worker")
    service.worker_kind = "local"
    service.poll_interval_sec = 0
    service.idle_exit_sec = 3600
    service.running = True
    service.system_status = ""
    service.worker_state = ""
    service.model_state = ""
    service.status_code = ""
    service.last_error = ""
    service._interrupted_checks_recovered = True
    service._db_failure_since = None
    times = iter([0.0, 601.0])
    service._clock = lambda: next(times)

    def fail(_operation):
        raise httpx.ConnectError("down")

    service._retry_db = fail
    service.set_error = MagicMock()
    monkeypatch.setattr(db_client, "get_db", lambda: object())

    assert service.run_daemon(once=False) == 1
    service.heartbeat_monitor.start.assert_called_once()
    service.heartbeat_monitor.stop.assert_called_once()



def test_non_transient_errors_do_not_count_toward_the_ten_minute_rule():
    service = WorkerService.__new__(WorkerService)
    service._clock = lambda: 1000.0
    service._db_failure_since = 900.0
    assert service._note_db_failure(ValueError("bad code")) is False
    assert service._db_failure_since is None
    assert is_transient_error(ValueError("bad code")) is False
    assert is_transient_error(httpx.PoolTimeout("pool")) is True
