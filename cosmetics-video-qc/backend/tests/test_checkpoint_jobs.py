from __future__ import annotations

from datetime import datetime, timedelta, timezone

from competitors.apify_client import APIFY_RUN_DEADLINE_SEC
from prediction.checkpoint_jobs import (
    checkpoint_apify_budget_status,
    checkpoint_lease_seconds,
    has_claimable_checkpoint_jobs,
    is_checkpoint_worker_enabled,
    process_one_checkpoint_job,
)


class _FakeResp:
    def __init__(self, data):
        self.data = data


class _FakeTable:
    def __init__(self, rows):
        self._rows = rows

    def select(self, *_args, **_kwargs):
        return self

    def in_(self, *_args, **_kwargs):
        return self

    def lte(self, *_args, **_kwargs):
        return self

    def gte(self, *_args, **_kwargs):
        return self

    @property
    def not_(self):
        return self

    def is_(self, *_args, **_kwargs):
        return self

    def limit(self, *_args, **_kwargs):
        return self

    def execute(self):
        return _FakeResp(self._rows)


class _FakeDB:
    def __init__(self, *, table_rows=None, rpc_responses=None):
        self._table_rows = table_rows or {}
        self._rpc_responses = rpc_responses or {}
        self.rpc_calls: list[tuple[str, dict]] = []

    def table(self, name: str):
        return _FakeTable(self._table_rows.get(name, []))

    def rpc(self, name: str, params: dict):
        self.rpc_calls.append((name, dict(params)))
        resp = self._rpc_responses.get(name, [])
        if callable(resp):
            resp = resp(params)
        return _FakeTable(resp)


def test_flag_and_lease_defaults(monkeypatch):
    monkeypatch.delenv("PREDICTION_CHECKPOINT_WORKER_ENABLED", raising=False)
    assert is_checkpoint_worker_enabled() is False
    monkeypatch.setenv("PREDICTION_CHECKPOINT_WORKER_ENABLED", "true")
    assert is_checkpoint_worker_enabled() is True
    assert checkpoint_lease_seconds() == 4 * APIFY_RUN_DEADLINE_SEC + 600


def test_apify_budget_safeguard_blocks_claim_when_cap_exceeded(monkeypatch):
    monkeypatch.setenv("PREDICTION_CHECKPOINT_DAILY_APIFY_BUDGET_USD", "1.0")
    db = _FakeDB(
        table_rows={
            "prediction_checkpoint_jobs": [
                {"apify_cost_usd": 0.65},
                {"apify_cost_usd": 0.40},
            ]
        }
    )
    status = checkpoint_apify_budget_status(db)
    assert status["blocked"] is True
    assert status["spend_usd"] == 1.05

    res = process_one_checkpoint_job(db, "worker-1")
    assert res["did_work"] is False
    assert res["reason"] == "apify_budget_blocked"
    rpc_names = [name for name, _ in db.rpc_calls]
    assert "sweep_prediction_checkpoint_jobs" in rpc_names
    assert "claim_due_prediction_checkpoint" not in rpc_names


def test_process_one_checkpoint_job_completes_and_recomputes_calibration_for_non_test_on_time():
    now = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)
    recomputed = {"count": 0}

    db = _FakeDB(
        table_rows={"prediction_checkpoint_jobs": []},
        rpc_responses={
            "sweep_prediction_checkpoint_jobs": [{"missed_count": 0}],
            "claim_due_prediction_checkpoint": [
                {
                    "id": "job-1",
                    "prediction_run_id": "run-1",
                    "link_generation": 1,
                    "checkpoint": "24h",
                    "platform": "instagram",
                    "published_post_url": "https://www.instagram.com/reel/ABC/",
                    "lease_token": "tok-1",
                    "attempts": 1,
                    "is_test": False,
                }
            ],
            "complete_prediction_checkpoint_job": [
                {
                    "ok": True,
                    "reason": "completed",
                    "actual_id": "act-1",
                    "actual_status": "on_time",
                    "job_status": "succeeded",
                }
            ],
        },
    )

    res = process_one_checkpoint_job(
        db,
        "worker-1",
        now_fn=lambda: now,
        scraper_fn=lambda platform, url: {
            "ok": True,
            "metrics": {
                "actual_views": 12000,
                "actual_likes": 400,
                "actual_comments": None,
                "actual_shares": None,
                "actual_saves": 50,
            },
            "error_code": None,
            "retryable": False,
            "apify_run_id": "apify-1",
            "cost_usd": 0.02,
            "request_started_at": now.isoformat().replace("+00:00", "Z"),
            "observed_at": now.isoformat().replace("+00:00", "Z"),
        },
        recompute_calibration_fn=lambda _db: recomputed.__setitem__("count", recomputed["count"] + 1),
    )

    assert res["did_work"] is True
    assert res["ok"] is True
    assert res["reason"] == "completed"
    assert res["actual_id"] == "act-1"
    assert res["actual_status"] == "on_time"
    assert res["job_status"] == "succeeded"
    assert res["calibration_recomputed"] is True
    assert recomputed["count"] == 1

    complete_call = [params for name, params in db.rpc_calls if name == "complete_prediction_checkpoint_job"][0]
    assert complete_call["p_actual_views"] == 12000
    assert complete_call["p_actual_comments"] is None
    assert "error_pct" not in complete_call


def test_process_one_checkpoint_job_treats_complete_ok_false_as_not_completed():
    now = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)
    recomputed = {"count": 0}

    db = _FakeDB(
        table_rows={"prediction_checkpoint_jobs": []},
        rpc_responses={
            "sweep_prediction_checkpoint_jobs": [{}],
            "claim_due_prediction_checkpoint": [
                {
                    "id": "job-refused",
                    "prediction_run_id": "run-1",
                    "link_generation": 1,
                    "checkpoint": "24h",
                    "platform": "instagram",
                    "published_post_url": "https://www.instagram.com/reel/ABC/",
                    "lease_token": "tok-1",
                    "attempts": 1,
                    "is_test": False,
                }
            ],
            "complete_prediction_checkpoint_job": [
                {
                    "ok": False,
                    "reason": "lease_token_mismatch",
                    "actual_id": None,
                    "actual_status": None,
                    "job_status": "running",
                }
            ],
        },
    )

    res = process_one_checkpoint_job(
        db,
        "worker-1",
        now_fn=lambda: now,
        scraper_fn=lambda _p, _u: {
            "ok": True,
            "metrics": {"actual_views": 12000, "actual_likes": 100, "actual_comments": 5, "actual_shares": 2, "actual_saves": 10},
            "error_code": None,
            "retryable": False,
            "apify_run_id": "apify-1",
            "cost_usd": 0.01,
            "request_started_at": now.isoformat().replace("+00:00", "Z"),
            "observed_at": now.isoformat().replace("+00:00", "Z"),
        },
        recompute_calibration_fn=lambda _db: recomputed.__setitem__("count", recomputed["count"] + 1),
    )

    assert res["did_work"] is True
    assert res["ok"] is False
    assert res["reason"] == "lease_token_mismatch"
    assert res["calibration_recomputed"] is False
    assert recomputed["count"] == 0


def test_process_one_checkpoint_job_skips_calibration_for_is_test_and_late():
    now = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)
    recomputed = {"count": 0}

    for is_test, actual_status in [(True, "on_time"), (False, "late")]:
        db = _FakeDB(
            table_rows={"prediction_checkpoint_jobs": []},
            rpc_responses={
                "sweep_prediction_checkpoint_jobs": [{}],
                "claim_due_prediction_checkpoint": [
                    {
                        "id": "job-1",
                        "prediction_run_id": "run-1",
                        "link_generation": 1,
                        "checkpoint": "24h",
                        "platform": "instagram",
                        "published_post_url": "https://www.instagram.com/reel/ABC/",
                        "lease_token": "tok-1",
                        "attempts": 1,
                        "is_test": is_test,
                    }
                ],
                "complete_prediction_checkpoint_job": [
                    {
                        "ok": True,
                        "reason": "completed",
                        "actual_id": "act-1",
                        "actual_status": actual_status,
                        "job_status": "succeeded",
                    }
                ],
            },
        )
        res = process_one_checkpoint_job(
            db,
            "worker-1",
            now_fn=lambda: now,
            use_stub_for_test=is_test,
            scraper_fn=None if is_test else (lambda p, u: {
                "ok": True,
                "metrics": {"actual_views": 5000, "actual_likes": 100, "actual_comments": 5, "actual_shares": 2, "actual_saves": 10},
                "error_code": None,
                "retryable": False,
                "apify_run_id": "apify-2",
                "cost_usd": 0.01,
                "request_started_at": now.isoformat().replace("+00:00", "Z"),
                "observed_at": now.isoformat().replace("+00:00", "Z"),
            }),
            recompute_calibration_fn=lambda _db: recomputed.__setitem__("count", recomputed["count"] + 1),
        )
        assert res["did_work"] is True
        assert res["ok"] is True
        assert res["calibration_recomputed"] is False

    assert recomputed["count"] == 0


def test_process_one_checkpoint_job_calls_fail_rpc_on_scraper_failure():
    now = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)
    next_try = (now + timedelta(minutes=15)).isoformat().replace("+00:00", "Z")
    db = _FakeDB(
        table_rows={"prediction_checkpoint_jobs": []},
        rpc_responses={
            "sweep_prediction_checkpoint_jobs": [{}],
            "claim_due_prediction_checkpoint": [
                {
                    "id": "job-2",
                    "prediction_run_id": "run-2",
                    "link_generation": 1,
                    "checkpoint": "24h",
                    "platform": "tiktok",
                    "published_post_url": "https://www.tiktok.com/@user/video/123",
                    "lease_token": "tok-2",
                    "attempts": 1,
                    "is_test": False,
                }
            ],
            "fail_prediction_checkpoint_job": [
                {
                    "ok": True,
                    "reason": "retry",
                    "job_status": "retry",
                    "next_attempt_at": next_try,
                }
            ],
        },
    )

    res = process_one_checkpoint_job(
        db,
        "worker-1",
        now_fn=lambda: now,
        scraper_fn=lambda _p, _u: {
            "ok": False,
            "metrics": None,
            "error_code": "provider_error",
            "retryable": True,
            "apify_run_id": "apify-err",
            "cost_usd": 0.01,
            "request_started_at": now.isoformat().replace("+00:00", "Z"),
            "observed_at": now.isoformat().replace("+00:00", "Z"),
        },
    )
    assert res["did_work"] is True
    assert res["ok"] is True
    assert res["reason"] == "retry"
    assert res["job_status"] == "retry"
    assert res["next_attempt_at"] == next_try
    fail_call = [params for name, params in db.rpc_calls if name == "fail_prediction_checkpoint_job"][0]
    assert fail_call["p_error_code"] == "provider_error"
    assert fail_call["p_retryable"] is True


def test_has_claimable_checkpoint_jobs_evaluates_windows():
    now = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)
    db_due = _FakeDB(
        table_rows={
            "prediction_checkpoint_jobs": [
                {
                    "id": "j1",
                    "status": "pending",
                    "attempts": 0,
                    "due_at": (now - timedelta(minutes=10)).isoformat(),
                    "grace_ends_at": (now + timedelta(hours=2)).isoformat(),
                    "late_ends_at": (now + timedelta(hours=12)).isoformat(),
                    "next_attempt_at": None,
                }
            ]
        }
    )
    assert has_claimable_checkpoint_jobs(db_due, now=now) is True

    db_future_retry = _FakeDB(
        table_rows={
            "prediction_checkpoint_jobs": [
                {
                    "id": "j2",
                    "status": "retry",
                    "attempts": 1,
                    "due_at": (now - timedelta(hours=1)).isoformat(),
                    "grace_ends_at": (now + timedelta(hours=2)).isoformat(),
                    "late_ends_at": (now + timedelta(hours=12)).isoformat(),
                    "next_attempt_at": (now + timedelta(minutes=20)).isoformat(),
                }
            ]
        }
    )
    assert has_claimable_checkpoint_jobs(db_future_retry, now=now) is False


def test_has_claimable_checkpoint_jobs_reclaims_expired_lease_but_not_live_lease():
    now = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)
    db_expired = _FakeDB(
        table_rows={
            "prediction_checkpoint_jobs": [
                {
                    "id": "j-expired",
                    "status": "running",
                    "attempts": 1,
                    "catch_up": False,
                    "locked_until": (now - timedelta(minutes=1)).isoformat(),
                    "due_at": (now - timedelta(hours=1)).isoformat(),
                    "grace_ends_at": (now + timedelta(hours=2)).isoformat(),
                    "late_ends_at": (now + timedelta(hours=12)).isoformat(),
                    "next_attempt_at": None,
                }
            ]
        }
    )
    assert has_claimable_checkpoint_jobs(db_expired, now=now) is True

    db_ineligible = _FakeDB(
        table_rows={
            "prediction_checkpoint_jobs": [
                {
                    "id": "j-live",
                    "status": "running",
                    "attempts": 1,
                    "catch_up": False,
                    "locked_until": (now + timedelta(minutes=10)).isoformat(),
                    "due_at": (now - timedelta(hours=1)).isoformat(),
                    "grace_ends_at": (now + timedelta(hours=2)).isoformat(),
                    "late_ends_at": (now + timedelta(hours=12)).isoformat(),
                    "next_attempt_at": None,
                },
                {
                    "id": "j-catchup",
                    "status": "running",
                    "attempts": 1,
                    "catch_up": True,
                    "locked_until": (now - timedelta(minutes=1)).isoformat(),
                    "due_at": (now - timedelta(hours=1)).isoformat(),
                    "grace_ends_at": (now + timedelta(hours=2)).isoformat(),
                    "late_ends_at": (now + timedelta(hours=12)).isoformat(),
                    "next_attempt_at": None,
                },
                {
                    "id": "j-max-attempts",
                    "status": "running",
                    "attempts": 5,
                    "catch_up": False,
                    "locked_until": (now - timedelta(minutes=1)).isoformat(),
                    "due_at": (now - timedelta(hours=1)).isoformat(),
                    "grace_ends_at": (now + timedelta(hours=2)).isoformat(),
                    "late_ends_at": (now + timedelta(hours=12)).isoformat(),
                    "next_attempt_at": None,
                },
                {
                    "id": "j-past-grace",
                    "status": "running",
                    "attempts": 1,
                    "catch_up": False,
                    "locked_until": (now - timedelta(minutes=1)).isoformat(),
                    "due_at": (now - timedelta(hours=2)).isoformat(),
                    "grace_ends_at": (now - timedelta(seconds=1)).isoformat(),
                    "late_ends_at": (now + timedelta(hours=12)).isoformat(),
                    "next_attempt_at": None,
                },
            ]
        }
    )
    assert has_claimable_checkpoint_jobs(db_ineligible, now=now) is False
