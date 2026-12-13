from __future__ import annotations

import json
import os
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlparse

import psycopg2
import psycopg2.extras
import pytest

from db.query_stats import get_dashboard_metrics
from prediction.calibration import PredictionCalibrator
from prediction.checkpoint_jobs import process_one_checkpoint_job
from prediction.checkpoint_policy import build_checkpoint_job_specs
from scrapers.stub_checkpoint_scraper import stub_fetch_checkpoint_post_metrics

DB_DIR = Path(__file__).resolve().parents[1] / "db"
P = datetime(2026, 12, 1, 0, 0, 0, tzinfo=timezone.utc)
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
    def __init__(self, data, count: int | None = None):
        self.data = data
        self.count = count if count is not None else (len(data) if isinstance(data, list) else 0)


class _PsycopgTableAdapter:
    def __init__(self, conn, table_name: str):
        self._conn = conn
        self._table = table_name
        self._cols = "*"
        self._where: list[tuple[str, list]] = []
        self._not = False
        self._limit: int | None = None
        self._upsert_rows: list[dict] | None = None

    def select(self, cols: str, **_kwargs):
        self._cols = cols
        return self

    def eq(self, col: str, val):
        self._where.append((f"{col} = %s", [val]))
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

    def order(self, *_args, **_kwargs):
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

    def upsert(self, row, **_kwargs):
        self._upsert_rows = [row] if isinstance(row, dict) else list(row)
        return self

    def execute(self):
        if self._upsert_rows is not None:
            return _Resp(self._upsert_rows)

        if self._table in ("content_features", "videos", "findings", "reports"):
            return _Resp([], count=0)

        if self._table == "prediction_actuals" and "prediction_runs(" in self._cols:
            with self._conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    """
                    SELECT
                        a.actual_views,
                        a.link_generation,
                        a.status,
                        jsonb_build_object(
                            'p50_views', r.p50_views,
                            'link_generation', r.link_generation,
                            'is_test', r.is_test
                        ) AS prediction_runs
                    FROM public.prediction_actuals a
                    JOIN public.prediction_runs r ON r.id = a.prediction_run_id
                    """
                )
                return _Resp([dict(r) for r in cur.fetchall()])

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
                p25_views BIGINT NOT NULL DEFAULT 8000,
                p50_views BIGINT NOT NULL DEFAULT 10000,
                p75_views BIGINT NOT NULL DEFAULT 12000,
                confidence_score NUMERIC(4, 3) NOT NULL DEFAULT 0.850,
                content_type TEXT DEFAULT 'product',
                product_category TEXT DEFAULT 'skincare',
                is_new_presenter BOOLEAN DEFAULT false,
                timing_score NUMERIC(5, 3) DEFAULT 1.0,
                novelty_penalty_applied BOOLEAN DEFAULT false,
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


def _create_and_link_run(
    conn,
    *,
    published_at: datetime = P,
    platform: str = "instagram",
    url: str = "https://www.instagram.com/reel/STUBMATRIX01/",
    is_test: bool = True,
) -> str:
    run_id = str(uuid.uuid4())
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO public.prediction_runs (
                id, video_id, job_id, platform, run_type,
                p25_views, p50_views, p75_views, is_test
            ) VALUES (%s, NULL, NULL, %s, 'automated_post_qc', 8000, 10000, 12000, %s)
            """,
            (run_id, platform, is_test),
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


def _job_statuses(conn, run_id: str) -> dict[str, tuple[str, int]]:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT checkpoint, status, attempts FROM public.prediction_checkpoint_jobs WHERE prediction_run_id = %s",
            (run_id,),
        )
        return {cp: (st, att) for cp, st, att in cur.fetchall()}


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


@pytest.mark.parametrize(
    "offset,expected_status",
    [
        (timedelta(hours=25), "on_time"),
        (timedelta(hours=30), "on_time"),
        (timedelta(hours=30, seconds=1), "late"),
    ],
)
def test_matrix_boundary_observations(pg_conn, offset: timedelta, expected_status: str):
    _create_and_link_run(pg_conn, published_at=P)
    now = P + offset
    db = _PsycopgDB(pg_conn)

    res = process_one_checkpoint_job(
        db,
        "worker-matrix",
        now_fn=lambda: now,
        use_stub_for_test=True,
    )
    assert res["did_work"] is True
    assert res["ok"] is True
    assert res["actual_status"] == expected_status


def test_matrix_claim_before_grace_end_observed_after_grace_end_is_late(pg_conn):
    _create_and_link_run(pg_conn, published_at=P)
    claim_time = P + timedelta(hours=29, minutes=59)
    obs_time = P + timedelta(hours=30, minutes=1)
    db = _PsycopgDB(pg_conn)

    res = process_one_checkpoint_job(
        db,
        "worker-matrix",
        now_fn=lambda: claim_time,
        scraper_fn=lambda platform, url: stub_fetch_checkpoint_post_metrics(
            platform, url, is_test=True, scenario="ok", observed_at=obs_time, now_fn=lambda: claim_time
        ),
    )
    assert res["did_work"] is True
    assert res["ok"] is True
    assert res["actual_status"] == "late"


def test_matrix_first_discovery_at_31h_succeeds_late_or_fails_immediately(pg_conn):
    t31 = P + timedelta(hours=31)
    db = _PsycopgDB(pg_conn)

    # Case A: catch-up succeeds -> late
    _create_and_link_run(pg_conn, published_at=P, url="https://www.instagram.com/reel/CATCHUP-OK/")
    res_ok = process_one_checkpoint_job(db, "worker-matrix", now_fn=lambda: t31, use_stub_for_test=True)
    assert res_ok["ok"] is True
    assert res_ok["actual_status"] == "late"
    assert res_ok["job_status"] == "succeeded"

    # Case B: catch-up fails -> failed immediately (no retries in catch-up)
    run_fail = _create_and_link_run(
        pg_conn,
        published_at=P,
        url="https://www.instagram.com/reel/stub-fail-retryable-catchup/",
    )
    res_fail = process_one_checkpoint_job(db, "worker-matrix", now_fn=lambda: t31, use_stub_for_test=True)
    assert res_fail["ok"] is True
    assert res_fail["job_status"] == "failed"
    assert _job_statuses(pg_conn, run_fail)["24h"] == ("failed", 1)


def test_matrix_24h_fails_after_4_attempts_and_72h_fails_after_5_attempts(pg_conn):
    db = _PsycopgDB(pg_conn)

    # 24h: grace window is 6h (24h..30h); retry delays are 15m, 1h, 3h, 6h -> 4th failure cannot fit +6h <= 30h
    run_24 = _create_and_link_run(
        pg_conn,
        published_at=P,
        url="https://www.instagram.com/reel/stub-fail-retryable-24h/",
    )
    t = P + timedelta(hours=24)
    for expected_attempt, delta in enumerate([timedelta(0), timedelta(minutes=15), timedelta(hours=1), timedelta(hours=3)], start=1):
        t = t + delta
        res = process_one_checkpoint_job(db, "worker-matrix", now_fn=lambda t=t: t, use_stub_for_test=True)
        assert res["did_work"] is True
        if expected_attempt < 4:
            assert res["job_status"] == "retry"
        else:
            assert res["job_status"] == "failed"
    assert _job_statuses(pg_conn, run_24)["24h"] == ("failed", 4)

    # 72h: grace window is 12h (72h..84h); all 4 retry delays sum to 10h15m <= 12h -> fails on 5th attempt
    t_72 = P + timedelta(hours=72)
    for expected_attempt, delta in enumerate(
        [timedelta(0), timedelta(minutes=15), timedelta(hours=1), timedelta(hours=3), timedelta(hours=6)],
        start=1,
    ):
        t_72 = t_72 + delta
        res = process_one_checkpoint_job(db, "worker-matrix", now_fn=lambda t=t_72: t, use_stub_for_test=True)
        assert res["did_work"] is True
        assert res["checkpoint"] == "72h"
        if expected_attempt < 5:
            assert res["job_status"] == "retry"
        else:
            assert res["job_status"] == "failed"
    assert _job_statuses(pg_conn, run_24)["72h"] == ("failed", 5)


def test_matrix_link_at_p_plus_5d_and_p_plus_10d(pg_conn):
    db = _PsycopgDB(pg_conn)

    # Link at P+5d (120h): 24h missed, 72h late, 7d & 30d pending
    run_5d = _create_and_link_run(pg_conn, published_at=P, url="https://www.instagram.com/reel/LINK5D/")
    t5d = P + timedelta(days=5)
    res_5d = process_one_checkpoint_job(db, "worker-matrix", now_fn=lambda: t5d, use_stub_for_test=True)
    assert res_5d["checkpoint"] == "72h"
    assert res_5d["actual_status"] == "late"
    st_5d = _job_statuses(pg_conn, run_5d)
    assert st_5d["24h"][0] == "missed"
    assert st_5d["72h"][0] == "succeeded"
    assert st_5d["7d"][0] == "pending"
    assert st_5d["30d"][0] == "pending"

    # Clean run_5d so next test only sees run_10d
    with pg_conn.cursor() as cur:
        cur.execute("DELETE FROM public.prediction_runs WHERE id = %s", (run_5d,))

    # Link at P+10d (240h): 24h & 72h missed, 7d late, 30d pending
    run_10d = _create_and_link_run(pg_conn, published_at=P, url="https://www.instagram.com/reel/LINK10D/")
    t10d = P + timedelta(days=10)
    res_10d = process_one_checkpoint_job(db, "worker-matrix", now_fn=lambda: t10d, use_stub_for_test=True)
    assert res_10d["checkpoint"] == "7d"
    assert res_10d["actual_status"] == "late"
    st_10d = _job_statuses(pg_conn, run_10d)
    assert st_10d["24h"][0] == "missed"
    assert st_10d["72h"][0] == "missed"
    assert st_10d["7d"][0] == "succeeded"
    assert st_10d["30d"][0] == "pending"


def test_matrix_zero_views_stored_missing_views_not_stored_and_unsupported_platforms(pg_conn):
    db = _PsycopgDB(pg_conn)
    t25 = P + timedelta(hours=25)

    # views=0 stored
    run_zero = _create_and_link_run(pg_conn, published_at=P, url="https://www.instagram.com/reel/stub-zero-views-1/")
    res_zero = process_one_checkpoint_job(db, "worker-matrix", now_fn=lambda: t25, use_stub_for_test=True)
    assert res_zero["ok"] is True
    assert res_zero["actual_status"] == "on_time"
    with pg_conn.cursor() as cur:
        cur.execute("SELECT actual_views FROM public.prediction_actuals WHERE prediction_run_id = %s", (run_zero,))
        assert cur.fetchone() == (0,)

    # views missing not stored (goes to retry)
    run_miss = _create_and_link_run(pg_conn, published_at=P, url="https://www.instagram.com/reel/stub-missing-views-1/")
    res_miss = process_one_checkpoint_job(db, "worker-matrix", now_fn=lambda: t25, use_stub_for_test=True)
    assert res_miss["ok"] is True
    assert res_miss["job_status"] == "retry"
    with pg_conn.cursor() as cur:
        cur.execute("SELECT COUNT(*) FROM public.prediction_actuals WHERE prediction_run_id = %s", (run_miss,))
        assert cur.fetchone()[0] == 0

    # facebook / youtube are tracked now (pending); a platform we do not know stays unsupported
    for plat, url, expected in [
        ("facebook", "https://www.facebook.com/reel/123456789/", "pending"),
        ("youtube", "https://www.youtube.com/shorts/abc123def", "pending"),
        ("snapchat", "https://www.snapchat.com/spotlight/abc123def", "unsupported"),
    ]:
        run_u = _create_and_link_run(pg_conn, published_at=P, platform=plat, url=url)
        statuses = _job_statuses(pg_conn, run_u)
        assert all(st == expected for st, _ in statuses.values())


def test_matrix_generation_isolation_and_direct_url_edit_blocked(pg_conn):
    # Use a non-test run with real NOW() - 25h so calibration/readers include current generation
    now = datetime.now(timezone.utc)
    pub = now - timedelta(hours=25)
    run_id = _create_and_link_run(
        pg_conn,
        published_at=pub,
        url="https://www.instagram.com/reel/POST-A/",
        is_test=False,
    )
    db = _PsycopgDB(pg_conn)

    # Direct edit of a linked URL must fail with a database error
    with pytest.raises(psycopg2.Error):
        with pg_conn.cursor() as cur:
            cur.execute("SAVEPOINT sp_url_edit")
            try:
                cur.execute(
                    "UPDATE public.prediction_runs SET published_post_url = 'https://www.instagram.com/reel/TAMPERED/' WHERE id = %s",
                    (run_id,),
                )
            except psycopg2.Error:
                cur.execute("ROLLBACK TO SAVEPOINT sp_url_edit")
                raise

    # Record gen-1 actual for Post A
    res_a = process_one_checkpoint_job(
        db,
        "worker-matrix",
        now_fn=lambda: now,
        scraper_fn=lambda platform, url: stub_fetch_checkpoint_post_metrics(
            platform, url, is_test=True, scenario="ok", observed_at=now, now_fn=lambda: now
        ),
        recompute_calibration_fn=lambda _db: None,
    )
    assert res_a["ok"] is True
    assert res_a["actual_status"] == "on_time"

    # Unlink Post A keeping data, then link Post B (generation 2)
    with pg_conn.cursor() as cur:
        cur.execute("SELECT * FROM public.unlink_prediction_post(%s, false)", (run_id,))
        specs_b = build_checkpoint_job_specs(pub, "instagram")
        cur.execute(
            """
            SELECT * FROM public.link_prediction_post(
                p_prediction_run_id => %s,
                p_published_post_url => 'https://www.instagram.com/reel/POST-B/',
                p_published_platform_post_id => NULL,
                p_published_at => %s,
                p_jobs => %s::jsonb
            )
            """,
            (run_id, pub, json.dumps(specs_b)),
        )
        assert cur.fetchone()[0] == "linked"

    # Readers must see NOTHING from generation 1 (Post A)
    diag = PredictionCalibrator.get_diagnostic_breakdown(db=db)
    assert diag["total_checkpoints"] == 0
    with patch("db.query_stats.get_db", return_value=db):
        dash = get_dashboard_metrics()
    assert dash["calibrationMape"] == "--"


def test_matrix_legacy_generation_zero_actual_is_hidden_by_readers(pg_conn):
    # Documented expected behavior (do not fix): legacy actuals written with
    # link_generation=0 and status='legacy_unverified' are excluded by the new readers.
    run_id = str(uuid.uuid4())
    with pg_conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO public.prediction_runs (
                id, video_id, job_id, platform, run_type,
                p25_views, p50_views, p75_views, is_test, link_generation
            ) VALUES (%s, NULL, NULL, 'instagram', 'automated_post_qc', 8000, 10000, 12000, false, 0)
            """,
            (run_id,),
        )
        cur.execute(
            """
            INSERT INTO public.prediction_actuals (
                prediction_run_id, checkpoint, actual_views, link_generation, status, error_pct, within_predicted_range
            ) VALUES (%s, '24h', 11000, 0, 'legacy_unverified', 10.0, true)
            """,
            (run_id,),
        )

    db = _PsycopgDB(pg_conn)
    diag = PredictionCalibrator.get_diagnostic_breakdown(db=db)
    assert diag["total_checkpoints"] == 0
    with patch("db.query_stats.get_db", return_value=db):
        dash = get_dashboard_metrics()
    assert dash["calibrationMape"] == "--"
