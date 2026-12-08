from __future__ import annotations

import json
import os
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse

import psycopg2
import psycopg2.extras
import pytest

from prediction.checkpoint_jobs import process_one_checkpoint_job
from prediction.checkpoint_policy import build_checkpoint_job_specs, format_utc_iso
from scrapers.stub_checkpoint_scraper import stub_fetch_checkpoint_post_metrics

DB_DIR = Path(__file__).resolve().parents[1] / "db"
DSN = (os.getenv("TEST_POSTGRES_DSN") or "").strip()


def _assert_local_test_dsn() -> str:
    if not DSN:
        pytest.skip("TEST_POSTGRES_DSN not set")
    parsed = urlparse(DSN)
    assert parsed.hostname in ("127.0.0.1", "localhost") and parsed.port not in (None, 5432), (
        f"Refusing to run DB tests against non-disposable DSN {parsed.hostname}:{parsed.port}"
    )
    return DSN


class _Resp:
    def __init__(self, data):
        self.data = data


class _PsycopgTableAdapter:
    def __init__(self, conn, table_name: str):
        self._conn = conn
        self._table = table_name
        self._cols = "*"
        self._where: list[tuple[str, list]] = []
        self._not = False
        self._limit: int | None = None

    def select(self, cols: str):
        self._cols = cols
        return self

    def gte(self, col: str, val):
        self._where.append((f"{col} >= %s", [val]))
        return self

    def lte(self, col: str, val):
        self._where.append((f"{col} <= %s", [val]))
        return self

    def in_(self, col: str, vals: list):
        self._where.append((f"{col} = ANY(%s)", [vals]))
        return self

    @property
    def not_(self):
        self._not = True
        return self

    def is_(self, col: str, val):
        if self._not and val == "null":
            self._where.append((f"{col} IS NOT NULL", []))
        elif val == "null":
            self._where.append((f"{col} IS NULL", []))
        self._not = False
        return self

    def limit(self, n: int):
        self._limit = n
        return self

    def execute(self):
        sql = f"SELECT {self._cols} FROM public.{self._table}"
        params: list = []
        if self._where:
            sql += " WHERE " + " AND ".join(clause for clause, _ in self._where)
            for _, p in self._where:
                params.extend(p)
        if self._limit is not None:
            sql += f" LIMIT {int(self._limit)}"
        with self._conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(sql, params)
            rows = [dict(r) for r in cur.fetchall()]
        return _Resp(rows)


class _PsycopgRpcAdapter:
    def __init__(self, conn, name: str, params: dict):
        self._conn = conn
        self._name = name
        self._params = params

    def execute(self):
        keys = list(self._params.keys())
        args = []
        placeholders = []
        for k in keys:
            v = self._params[k]
            if k == "p_jobs":
                placeholders.append(f"{k} => %s::jsonb")
                args.append(json.dumps(v))
            else:
                placeholders.append(f"{k} => %s")
                args.append(v)
        sql = f"SELECT * FROM public.{self._name}({', '.join(placeholders)})"
        with self._conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(sql, args)
            rows = [dict(r) for r in cur.fetchall()]
        return _Resp(rows)


class _PsycopgDB:
    def __init__(self, conn):
        self._conn = conn

    def table(self, name: str):
        return _PsycopgTableAdapter(self._conn, name)

    def rpc(self, name: str, params: dict):
        return _PsycopgRpcAdapter(self._conn, name, params)


def _insert_linked_run(
    conn,
    *,
    published_at: datetime,
    is_test: bool,
    platform: str = "instagram",
    url: str = "https://www.instagram.com/reel/TESTPROC123/",
) -> str:
    video_id = str(uuid.uuid4())
    job_id = str(uuid.uuid4())
    run_id = str(uuid.uuid4())
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO public.prediction_runs (
                id, video_id, job_id, platform, run_type,
                p25_views, p50_views, p75_views, is_test
            ) VALUES (%s, %s, %s, %s, 'automated_post_qc', 8000, 10000, 12000, %s)
            """,
            (run_id, video_id, job_id, platform, is_test),
        )
        specs = build_checkpoint_job_specs(published_at, platform)
        cur.execute(
            """
            SELECT * FROM public.link_prediction_post(
                p_prediction_run_id => %s,
                p_published_post_url => %s,
                p_published_platform_post_id => NULL,
                p_published_at => %s,
                p_jobs => %s::jsonb
            )
            """,
            (run_id, url, published_at, json.dumps(specs)),
        )
        row = cur.fetchone()
        assert row and row[0] == "linked"
    return run_id


def _bootstrap_schema(conn) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """
            DO $$ BEGIN
                IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
                IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
                IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
            END $$;
            DROP TABLE IF EXISTS public.prediction_checkpoint_jobs, public.prediction_actuals, public.prediction_runs CASCADE;
            CREATE TABLE public.prediction_runs (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                video_id UUID,
                job_id UUID,
                platform TEXT NOT NULL,
                run_type TEXT NOT NULL DEFAULT 'automated_post_qc',
                published_post_url TEXT,
                published_platform_post_id TEXT,
                published_at TIMESTAMPTZ,
                post_linked_at TIMESTAMPTZ,
                is_link_locked BOOLEAN DEFAULT false,
                status TEXT NOT NULL DEFAULT 'completed',
                p25_views BIGINT NOT NULL DEFAULT 1000,
                p50_views BIGINT NOT NULL DEFAULT 2000,
                p75_views BIGINT NOT NULL DEFAULT 4000,
                confidence_score NUMERIC(4, 3) NOT NULL DEFAULT 0.850,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
            CREATE TABLE public.prediction_actuals (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                prediction_run_id UUID NOT NULL REFERENCES public.prediction_runs(id) ON DELETE CASCADE,
                checkpoint TEXT NOT NULL CHECK (checkpoint IN ('24h', '72h', '7d', '30d')),
                recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                actual_views BIGINT NOT NULL DEFAULT 0,
                actual_likes BIGINT NOT NULL DEFAULT 0,
                actual_comments BIGINT NOT NULL DEFAULT 0,
                actual_shares BIGINT NOT NULL DEFAULT 0,
                actual_saves BIGINT NOT NULL DEFAULT 0,
                actual_engagement_rate NUMERIC(6, 4) DEFAULT 0.0,
                within_predicted_range BOOLEAN,
                error_pct NUMERIC(6, 2),
                CONSTRAINT uq_prediction_actuals_run_checkpoint UNIQUE(prediction_run_id, checkpoint)
            );
            """
        )
        for name in (
            "migration_016_atomic_prediction_unlink.sql",
            "migration_058_prediction_checkpoint_jobs.sql",
            "migration_059_unique_automated_prediction_run_per_job.sql",
            "migration_060_prediction_actuals_generation_unique.sql",
        ):
            cur.execute((DB_DIR / name).read_text(encoding="utf-8"))
    conn.commit()


@pytest.fixture()
def pg_conn():
    dsn = _assert_local_test_dsn()
    conn = psycopg2.connect(dsn)
    conn.autocommit = False
    _bootstrap_schema(conn)
    try:
        yield conn
    finally:
        conn.rollback()
        conn.close()


def test_process_one_checkpoint_job_on_time_success_non_test_recomputes_calibration(pg_conn):
    now = datetime.now(timezone.utc)
    pub = now - timedelta(hours=25)
    _insert_linked_run(pg_conn, published_at=pub, is_test=False)

    recomputed = {"count": 0}
    db = _PsycopgDB(pg_conn)

    res = process_one_checkpoint_job(
        db,
        "worker-pg-1",
        now_fn=lambda: now,
        scraper_fn=lambda platform, url: stub_fetch_checkpoint_post_metrics(
            platform, url, is_test=True, scenario="ok", observed_at=now, now_fn=lambda: now
        ),
        recompute_calibration_fn=lambda _db: recomputed.__setitem__("count", recomputed["count"] + 1),
    )

    assert res["did_work"] is True
    assert res["ok"] is True
    assert res["reason"] == "completed"
    assert res["actual_status"] == "on_time"
    assert res["job_status"] == "succeeded"
    assert res["calibration_recomputed"] is True
    assert recomputed["count"] == 1


def test_process_one_checkpoint_job_late_success_skips_calibration(pg_conn):
    now = datetime.now(timezone.utc)
    # 24h checkpoint: grace_end=30h, late_end=48h -> 36h age is catch-up/late
    pub = now - timedelta(hours=36)
    _insert_linked_run(pg_conn, published_at=pub, is_test=False)

    recomputed = {"count": 0}
    db = _PsycopgDB(pg_conn)

    res = process_one_checkpoint_job(
        db,
        "worker-pg-2",
        now_fn=lambda: now,
        scraper_fn=lambda platform, url: stub_fetch_checkpoint_post_metrics(
            platform, url, is_test=True, scenario="ok", observed_at=now, now_fn=lambda: now
        ),
        recompute_calibration_fn=lambda _db: recomputed.__setitem__("count", recomputed["count"] + 1),
    )

    assert res["did_work"] is True
    assert res["ok"] is True
    assert res["reason"] == "completed"
    assert res["actual_status"] == "late"
    assert res["job_status"] == "succeeded"
    assert res["calibration_recomputed"] is False
    assert recomputed["count"] == 0


def test_process_one_checkpoint_job_retryable_failure_schedules_retry(pg_conn):
    now = datetime.now(timezone.utc)
    pub = now - timedelta(hours=25)
    _insert_linked_run(pg_conn, published_at=pub, is_test=False)

    db = _PsycopgDB(pg_conn)
    res = process_one_checkpoint_job(
        db,
        "worker-pg-3",
        now_fn=lambda: now,
        scraper_fn=lambda platform, url: stub_fetch_checkpoint_post_metrics(
            platform, url, is_test=True, scenario="retryable_error", observed_at=now, now_fn=lambda: now
        ),
    )

    assert res["did_work"] is True
    assert res["ok"] is True
    assert res["reason"] == "retry"
    assert res["job_status"] == "retry"
    assert res["next_attempt_at"] is not None
    assert res["calibration_recomputed"] is False


def test_process_one_checkpoint_job_lease_refusal_reports_ok_false_and_no_calibration(pg_conn):
    now = datetime.now(timezone.utc)
    pub = now - timedelta(hours=25)
    run_id = _insert_linked_run(pg_conn, published_at=pub, is_test=False)

    recomputed = {"count": 0}
    db = _PsycopgDB(pg_conn)

    def _scraper_with_stolen_lease(platform, url):
        with pg_conn.cursor() as cur:
            cur.execute(
                "UPDATE public.prediction_checkpoint_jobs SET lease_token = %s WHERE prediction_run_id = %s AND status = 'running'",
                (str(uuid.uuid4()), run_id),
            )
        return stub_fetch_checkpoint_post_metrics(
            platform, url, is_test=True, scenario="ok", observed_at=now, now_fn=lambda: now
        )

    res = process_one_checkpoint_job(
        db,
        "worker-pg-4",
        now_fn=lambda: now,
        scraper_fn=_scraper_with_stolen_lease,
        recompute_calibration_fn=lambda _db: recomputed.__setitem__("count", recomputed["count"] + 1),
    )

    assert res["did_work"] is True
    assert res["ok"] is False
    assert res["reason"] == "lease_token_mismatch"
    assert res["calibration_recomputed"] is False
    assert recomputed["count"] == 0


def test_process_one_checkpoint_job_is_test_run_never_recomputes_calibration(pg_conn):
    pub = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
    obs = pub + timedelta(hours=25)
    _insert_linked_run(pg_conn, published_at=pub, is_test=True)

    recomputed = {"count": 0}
    db = _PsycopgDB(pg_conn)

    res = process_one_checkpoint_job(
        db,
        "worker-pg-5",
        now_fn=lambda: obs,
        use_stub_for_test=True,
        recompute_calibration_fn=lambda _db: recomputed.__setitem__("count", recomputed["count"] + 1),
    )

    assert res["did_work"] is True
    assert res["ok"] is True
    assert res["reason"] == "completed"
    assert res["actual_status"] == "on_time"
    assert res["is_test"] is True
    assert res["calibration_recomputed"] is False
    assert recomputed["count"] == 0
    # Verify actual row was written in Postgres for the test run
    with pg_conn.cursor() as cur:
        cur.execute("SELECT status, actual_views FROM public.prediction_actuals")
        row = cur.fetchone()
        assert row == ("on_time", 15000)
    assert format_utc_iso(obs).endswith("Z")
