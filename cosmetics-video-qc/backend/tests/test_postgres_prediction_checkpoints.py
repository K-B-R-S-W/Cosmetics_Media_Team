from __future__ import annotations

import json
import os
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse

import psycopg2
import pytest
from psycopg2.extras import Json

from prediction.checkpoint_policy import build_checkpoint_job_specs

DB_DIR = Path(__file__).resolve().parents[1] / "db"
ANCHOR = datetime(2026, 12, 1, 0, 0, 0, tzinfo=timezone.utc)


def _require_disposable_local_dsn() -> str:
    dsn = os.getenv("TEST_POSTGRES_DSN")
    if not dsn:
        pytest.skip("requires disposable TEST_POSTGRES_DSN")
    parsed = urlparse(dsn)
    host = parsed.hostname or ""
    port = parsed.port or 5432
    if host not in ("127.0.0.1", "localhost"):
        raise RuntimeError(f"Refusing non-local TEST_POSTGRES_DSN host: {host}:{port}")
    return dsn


def _reset_base_schema(cur) -> None:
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
    cur.execute((DB_DIR / "migration_016_atomic_prediction_unlink.sql").read_text(encoding="utf-8"))


def _apply_058_to_060(cur) -> None:
    for name in (
        "migration_058_prediction_checkpoint_jobs.sql",
        "migration_059_unique_automated_prediction_run_per_job.sql",
        "migration_060_prediction_actuals_generation_unique.sql",
    ):
        cur.execute((DB_DIR / name).read_text(encoding="utf-8"))


def _insert_run(cur, *, platform="instagram", run_type="automated_post_qc", job_id=None, is_test=True) -> str:
    run_id = str(uuid.uuid4())
    cur.execute(
        """
        INSERT INTO public.prediction_runs (id, job_id, platform, run_type, is_test, p25_views, p50_views, p75_views, confidence_score)
        VALUES (%s, %s, %s, %s, %s, 1000, 2000, 4000, 0.850)
        """,
        (run_id, job_id, platform, run_type, is_test),
    )
    return run_id


def _link_run(cur, run_id: str, url: str, platform: str, published_at: datetime = ANCHOR):
    jobs = build_checkpoint_job_specs(published_at, platform)
    cur.execute(
        "SELECT * FROM public.link_prediction_post(%s, %s, NULL, %s, %s::jsonb)",
        (run_id, url, published_at, Json(jobs)),
    )
    return cur.fetchone()


def test_migrations_058_059_060_idempotent_rerun_and_down_files():
    dsn = _require_disposable_local_dsn()
    conn = psycopg2.connect(dsn)
    conn.autocommit = True
    try:
        with conn.cursor() as cur:
            _reset_base_schema(cur)

            legacy_linked_id = str(uuid.uuid4())
            cur.execute(
                """
                INSERT INTO public.prediction_runs (id, platform, run_type, published_post_url, published_at, post_linked_at, is_link_locked)
                VALUES (%s, 'instagram', 'automated_post_qc', 'https://instagram.com/p/LEGACY1/', NOW(), NOW(), true)
                """,
                (legacy_linked_id,),
            )

            sql_058 = (DB_DIR / "migration_058_prediction_checkpoint_jobs.sql").read_text(encoding="utf-8")
            sql_059 = (DB_DIR / "migration_059_unique_automated_prediction_run_per_job.sql").read_text(encoding="utf-8")
            sql_060 = (DB_DIR / "migration_060_prediction_actuals_generation_unique.sql").read_text(encoding="utf-8")

            cur.execute(sql_058)
            cur.execute(sql_058)
            cur.execute("SELECT link_generation FROM public.prediction_runs WHERE id = %s", (legacy_linked_id,))
            assert cur.fetchone()[0] == 1

            cur.execute(sql_059)
            cur.execute(sql_059)

            cur.execute(sql_060)
            cur.execute(sql_060)

            cur.execute(
                """
                INSERT INTO public.prediction_actuals (prediction_run_id, link_generation, checkpoint, actual_views)
                VALUES (%s, 1, '24h', 500)
                """,
                (legacy_linked_id,),
            )
            with pytest.raises(psycopg2.Error, match="Refusing to roll back migration_060"):
                cur.execute((DB_DIR / "migration_060_prediction_actuals_generation_unique_down.sql").read_text(encoding="utf-8"))
            cur.execute("ROLLBACK")

            cur.execute("DELETE FROM public.prediction_actuals WHERE prediction_run_id = %s", (legacy_linked_id,))
            cur.execute((DB_DIR / "migration_060_prediction_actuals_generation_unique_down.sql").read_text(encoding="utf-8"))
            cur.execute((DB_DIR / "migration_059_unique_automated_prediction_run_per_job_down.sql").read_text(encoding="utf-8"))
            cur.execute((DB_DIR / "migration_058_prediction_checkpoint_jobs_down.sql").read_text(encoding="utf-8"))

            cur.execute("SELECT to_regclass('public.prediction_checkpoint_jobs')")
            assert cur.fetchone()[0] is None
            cur.execute("SELECT 1 FROM pg_indexes WHERE indexname = 'uq_prediction_runs_automated_job_id'")
            assert cur.fetchone() is None
            cur.execute("SELECT 1 FROM pg_constraint WHERE conname = 'uq_prediction_actuals_run_checkpoint'")
            assert cur.fetchone() is not None
    finally:
        conn.close()


def test_triggers_rls_and_unique_automated_job_id():
    dsn = _require_disposable_local_dsn()
    conn = psycopg2.connect(dsn)
    conn.autocommit = True
    try:
        with conn.cursor() as cur:
            _reset_base_schema(cur)
            _apply_058_to_060(cur)

            with pytest.raises(psycopg2.Error, match="non-blank published_post_url"):
                cur.execute(
                    """
                    INSERT INTO public.prediction_runs (platform, run_type, published_post_url)
                    VALUES ('instagram', 'automated_post_qc', 'https://instagram.com/p/PRELINK/')
                    """
                )

            job_id = str(uuid.uuid4())
            run_id = _insert_run(cur, platform="instagram", job_id=job_id, is_test=True)

            with pytest.raises(psycopg2.Error):
                _insert_run(cur, platform="instagram", job_id=job_id, is_test=True)

            what_if_id = _insert_run(cur, platform="instagram", run_type="what_if_scenario", job_id=job_id, is_test=True)
            assert what_if_id != run_id

            with pytest.raises(psycopg2.Error, match="is_test is immutable"):
                cur.execute("UPDATE public.prediction_runs SET is_test = false WHERE id = %s", (run_id,))

            with pytest.raises(psycopg2.Error, match="link_generation cannot be edited directly"):
                cur.execute("UPDATE public.prediction_runs SET link_generation = 5 WHERE id = %s", (run_id,))

            linked = _link_run(cur, run_id, "https://instagram.com/reel/ABC123/", "instagram")
            assert linked[0] == "linked"
            assert linked[3] == 1
            assert linked[9] == 4

            conflict = _link_run(cur, run_id, "https://instagram.com/reel/OTHER/", "instagram")
            assert conflict[0] == "conflict"

            with pytest.raises(psycopg2.Error, match="cannot modify published_post_url"):
                cur.execute(
                    "UPDATE public.prediction_runs SET published_post_url = 'https://instagram.com/reel/CHANGED/' WHERE id = %s",
                    (run_id,),
                )
            with pytest.raises(psycopg2.Error, match="cannot modify published_post_url"):
                cur.execute(
                    "UPDATE public.prediction_runs SET published_at = NOW() WHERE id = %s",
                    (run_id,),
                )
            with pytest.raises(psycopg2.Error, match="cannot modify published_post_url"):
                cur.execute(
                    "UPDATE public.prediction_runs SET platform = 'tiktok' WHERE id = %s",
                    (run_id,),
                )

            cur.execute("SELECT relrowsecurity FROM pg_class WHERE relname = 'prediction_checkpoint_jobs'")
            assert cur.fetchone()[0] is True
            cur.execute("SELECT has_function_privilege('anon', 'public.claim_due_prediction_checkpoint(text,integer,timestamptz)', 'EXECUTE')")
            assert cur.fetchone()[0] is False
            cur.execute("SELECT has_function_privilege('service_role', 'public.claim_due_prediction_checkpoint(text,integer,timestamptz)', 'EXECUTE')")
            assert cur.fetchone()[0] is True
    finally:
        conn.close()


def test_state_table_observations_retries_catchup_and_null_secondary_counts():
    dsn = _require_disposable_local_dsn()
    conn = psycopg2.connect(dsn)
    conn.autocommit = True
    try:
        with conn.cursor() as cur:
            _reset_base_schema(cur)
            _apply_058_to_060(cur)

            yt_run = _insert_run(cur, platform="snapchat", is_test=True)
            _link_run(cur, yt_run, "https://www.snapchat.com/spotlight/abc", "snapchat")
            cur.execute("SELECT DISTINCT status FROM public.prediction_checkpoint_jobs WHERE prediction_run_id = %s", (yt_run,))
            assert cur.fetchall() == [("unsupported",)]

            run_on_time = _insert_run(cur, platform="instagram", is_test=True)
            _link_run(cur, run_on_time, "https://instagram.com/reel/ONTIME/", "instagram")

            t_25h = ANCHOR + timedelta(hours=25)
            cur.execute("SELECT * FROM public.claim_due_prediction_checkpoint('w1', 1800, %s)", (t_25h,))
            job = cur.fetchone()
            assert job is not None
            job_id, gen, cp, attempts, catch_up, token = job[0], job[2], job[3], job[11], job[12], job[13]
            assert (cp, attempts, catch_up) == ("24h", 1, False)

            cur.execute(
                "SELECT ok, reason FROM public.complete_prediction_checkpoint_job(%s, %s, %s, %s, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, %s)",
                (job_id, token, gen, t_25h, t_25h),
            )
            assert cur.fetchone() == (False, "views_required")

            cur.execute(
                "SELECT ok, reason, actual_id, actual_status, job_status FROM public.complete_prediction_checkpoint_job(%s, %s, %s, %s, 0, NULL, NULL, NULL, NULL, 'apify-1', 0.01, %s, %s)",
                (job_id, token, gen, ANCHOR + timedelta(hours=30), t_25h, t_25h + timedelta(seconds=10)),
            )
            ok, reason, actual_id, actual_status, job_status = cur.fetchone()
            assert (ok, reason, actual_status, job_status) == (True, "completed", "on_time", "succeeded")
            cur.execute(
                "SELECT actual_views, actual_likes, actual_comments, actual_shares, actual_saves, status, link_generation FROM public.prediction_actuals WHERE id = %s",
                (actual_id,),
            )
            assert cur.fetchone() == (0, 0, 0, 0, 0, "on_time", 1)

            cur.execute("SELECT * FROM public.claim_due_prediction_checkpoint('w1', 1800, %s)", (ANCHOR + timedelta(hours=85),))
            job_cu = cur.fetchone()
            assert job_cu[3] == "72h" and job_cu[12] is True
            cur.execute(
                "SELECT ok, reason, actual_status, job_status FROM public.complete_prediction_checkpoint_job(%s, %s, %s, %s, 1500, 10, 2, 1, 3, NULL, NULL, NULL, %s)",
                (job_cu[0], job_cu[13], job_cu[2], ANCHOR + timedelta(hours=85), ANCHOR + timedelta(hours=85, seconds=5)),
            )
            assert cur.fetchone() == (True, "completed", "late", "succeeded")

            cur.execute("SELECT * FROM public.claim_due_prediction_checkpoint('w1', 1800, %s)", (ANCHOR + timedelta(days=8, hours=1),))
            job_after = cur.fetchone()
            assert job_after[3] == "7d" and job_after[12] is True
            cur.execute(
                "SELECT ok, reason, job_status FROM public.complete_prediction_checkpoint_job(%s, %s, %s, %s, 2000, 10, 2, 1, 3, NULL, NULL, NULL, %s)",
                (job_after[0], job_after[13], job_after[2], ANCHOR + timedelta(days=30), ANCHOR + timedelta(days=8, hours=1, seconds=5)),
            )
            assert cur.fetchone() == (False, "observed_after_window", "failed")
            cur.execute("SELECT count(*) FROM public.prediction_actuals WHERE job_id = %s", (job_after[0],))
            assert cur.fetchone()[0] == 0

            cur.execute("SELECT * FROM public.claim_due_prediction_checkpoint('w1', 1800, %s)", (ANCHOR + timedelta(days=34),))
            job_cu_fail = cur.fetchone()
            assert job_cu_fail[3] == "30d" and job_cu_fail[12] is True
            cur.execute(
                "SELECT ok, reason, job_status FROM public.fail_prediction_checkpoint_job(%s, %s, %s, 'provider_error', 'boom', true, NULL, NULL, %s)",
                (job_cu_fail[0], job_cu_fail[13], job_cu_fail[2], ANCHOR + timedelta(days=34, seconds=5)),
            )
            assert cur.fetchone() == (True, "failed", "failed")

            run_retry = _insert_run(cur, platform="tiktok", is_test=True)
            _link_run(cur, run_retry, "https://tiktok.com/@b/video/123", "tiktok")
            t = ANCHOR + timedelta(hours=24)
            for expected_attempt in range(1, 5):
                cur.execute("SELECT * FROM public.claim_due_prediction_checkpoint('w1', 1800, %s)", (t,))
                j = cur.fetchone()
                assert j[3] == "24h" and j[11] == expected_attempt
                cur.execute(
                    "SELECT ok, job_status, next_attempt_at FROM public.fail_prediction_checkpoint_job(%s, %s, %s, 'metric_unavailable', 'no views', true, NULL, NULL, %s)",
                    (j[0], j[13], j[2], t + timedelta(seconds=1)),
                )
                ok, st, next_at = cur.fetchone()
                assert ok is True
                if expected_attempt < 4:
                    assert st == "retry" and next_at is not None
                    t = next_at
                else:
                    assert st == "failed" and next_at is None

            cur.execute("SELECT * FROM public.claim_due_prediction_checkpoint('w1', 1800, %s)", (ANCHOR + timedelta(hours=72),))
            j_nr = cur.fetchone()
            assert j_nr[3] == "72h"
            cur.execute(
                "SELECT ok, job_status FROM public.fail_prediction_checkpoint_job(%s, %s, %s, 'invalid_url', 'bad host', false, NULL, NULL, %s)",
                (j_nr[0], j_nr[13], j_nr[2], ANCHOR + timedelta(hours=72, seconds=5)),
            )
            assert cur.fetchone() == (True, "failed")

            cur.execute("SELECT missed_count, retry_expired_count, lease_failed_count FROM public.sweep_prediction_checkpoint_jobs(%s)", (ANCHOR + timedelta(days=40),))
            missed, retry_exp, lease_fail = cur.fetchone()
            assert missed == 2 and retry_exp == 0 and lease_fail == 0
    finally:
        conn.close()


def test_five_lease_cases_two_worker_fencing_and_unlink_generation_isolation():
    dsn = _require_disposable_local_dsn()
    conn = psycopg2.connect(dsn)
    conn.autocommit = True
    try:
        with conn.cursor() as cur:
            _reset_base_schema(cur)
            _apply_058_to_060(cur)

            run_id = _insert_run(cur, platform="instagram", is_test=True)
            _link_run(cur, run_id, "https://instagram.com/reel/LEASE1/", "instagram")

            t0 = ANCHOR + timedelta(hours=24)
            cur.execute("SELECT * FROM public.claim_due_prediction_checkpoint('worker-A', 600, %s)", (t0,))
            j1 = cur.fetchone()
            token1 = j1[13]
            assert j1[11] == 1

            cur.execute("SELECT * FROM public.claim_due_prediction_checkpoint('worker-B', 600, %s)", (t0 + timedelta(seconds=300),))
            assert cur.fetchone() is None

            t_reclaim = t0 + timedelta(seconds=601)
            cur.execute("SELECT * FROM public.claim_due_prediction_checkpoint('worker-B', 600, %s)", (t_reclaim,))
            j2 = cur.fetchone()
            token2 = j2[13]
            assert j2[0] == j1[0] and j2[11] == 2 and token2 != token1

            cur.execute(
                "SELECT ok, reason FROM public.complete_prediction_checkpoint_job(%s, %s, 1, %s, 9999, 1, 1, 0, 0, NULL, NULL, NULL, %s)",
                (j1[0], token1, t_reclaim, t_reclaim + timedelta(seconds=5)),
            )
            assert cur.fetchone() == (False, "lease_token_mismatch")

            cur.execute(
                "SELECT ok, reason FROM public.fail_prediction_checkpoint_job(%s, %s, 1, 'err', 'stale', true, NULL, NULL, %s)",
                (j1[0], token1, t_reclaim + timedelta(seconds=5)),
            )
            assert cur.fetchone() == (False, "lease_token_mismatch")

            cur.execute(
                "SELECT ok, reason, actual_status FROM public.complete_prediction_checkpoint_job(%s, %s, 1, %s, 2200, 50, 5, 2, 1, NULL, NULL, NULL, %s)",
                (j2[0], token2, t_reclaim, t_reclaim + timedelta(seconds=10)),
            )
            assert cur.fetchone() == (True, "completed", "on_time")

            t72 = ANCHOR + timedelta(hours=72)
            cur.execute("SELECT * FROM public.claim_due_prediction_checkpoint('worker-A', 600, %s)", (t72,))
            j_after_grace = cur.fetchone()
            cur.execute("SELECT lease_failed_count FROM public.sweep_prediction_checkpoint_jobs(%s)", (ANCHOR + timedelta(hours=85),))
            assert cur.fetchone()[0] == 1
            cur.execute("SELECT status, last_error_code FROM public.prediction_checkpoint_jobs WHERE id = %s", (j_after_grace[0],))
            assert cur.fetchone() == ("failed", "lease_expired")

            t7d_cu = ANCHOR + timedelta(days=8, hours=1)
            cur.execute("SELECT * FROM public.claim_due_prediction_checkpoint('worker-A', 600, %s)", (t7d_cu,))
            j_cu_lease = cur.fetchone()
            assert j_cu_lease[3] == "7d" and j_cu_lease[12] is True
            cur.execute("SELECT lease_failed_count FROM public.sweep_prediction_checkpoint_jobs(%s)", (t7d_cu + timedelta(seconds=601),))
            assert cur.fetchone()[0] == 1

            t30d = ANCHOR + timedelta(days=30)
            for attempt in range(1, 6):
                cur.execute("SELECT * FROM public.claim_due_prediction_checkpoint('worker-A', 600, %s)", (t30d + timedelta(seconds=601 * (attempt - 1)),))
                j_max = cur.fetchone()
                assert j_max[3] == "30d" and j_max[11] == attempt
            cur.execute("SELECT lease_failed_count FROM public.sweep_prediction_checkpoint_jobs(%s)", (t30d + timedelta(seconds=601 * 5),))
            assert cur.fetchone()[0] == 1

            run_unlink = _insert_run(cur, platform="instagram", is_test=True)
            _link_run(cur, run_unlink, "https://instagram.com/reel/GEN1/", "instagram")
            cur.execute("SELECT * FROM public.claim_due_prediction_checkpoint('worker-A', 600, %s)", (ANCHOR + timedelta(hours=24),))
            j_u = cur.fetchone()
            cur.execute(
                "SELECT ok, actual_status FROM public.complete_prediction_checkpoint_job(%s, %s, 1, %s, 1234, 0, 0, 0, 0, NULL, NULL, NULL, %s)",
                (j_u[0], j_u[13], ANCHOR + timedelta(hours=24), ANCHOR + timedelta(hours=24, seconds=5)),
            )
            assert cur.fetchone() == (True, "on_time")

            cur.execute("SELECT prediction_run_id, previous_url, actuals_deleted FROM public.unlink_prediction_post(%s, false)", (run_unlink,))
            assert cur.fetchone() == (run_unlink, "https://instagram.com/reel/GEN1/", 0)
            cur.execute("SELECT count(*) FROM public.prediction_checkpoint_jobs WHERE prediction_run_id = %s AND link_generation = 1 AND status = 'cancelled'", (run_unlink,))
            assert cur.fetchone()[0] == 3

            linked2 = _link_run(cur, run_unlink, "https://instagram.com/reel/GEN2/", "instagram")
            assert linked2[3] == 2
            cur.execute("SELECT * FROM public.claim_due_prediction_checkpoint('worker-A', 600, %s)", (ANCHOR + timedelta(hours=24),))
            j_u2 = cur.fetchone()
            assert j_u2[2] == 2
            cur.execute(
                "SELECT ok, actual_status FROM public.complete_prediction_checkpoint_job(%s, %s, 2, %s, 5678, 0, 0, 0, 0, NULL, NULL, NULL, %s)",
                (j_u2[0], j_u2[13], ANCHOR + timedelta(hours=24), ANCHOR + timedelta(hours=24, seconds=5)),
            )
            assert cur.fetchone() == (True, "on_time")

            cur.execute("SELECT actuals_deleted FROM public.unlink_prediction_post(%s, true)", (run_unlink,))
            assert cur.fetchone()[0] == 1
            cur.execute("SELECT link_generation, actual_views FROM public.prediction_actuals WHERE prediction_run_id = %s", (run_unlink,))
            assert cur.fetchall() == [(1, 1234)]

            real_run = _insert_run(cur, platform="instagram", is_test=False)
            _link_run(cur, real_run, "https://instagram.com/reel/REAL1/", "instagram", published_at=datetime.now(timezone.utc) + timedelta(days=5))
            cur.execute("SELECT * FROM public.claim_due_prediction_checkpoint('worker-A', 600, %s)", (datetime.now(timezone.utc) + timedelta(days=10),))
            assert cur.fetchone() is None
    finally:
        conn.close()


def test_complete_and_fail_do_not_deadlock_with_concurrent_unlink():
    dsn = _require_disposable_local_dsn()
    for mode in ("complete", "fail"):
        setup = psycopg2.connect(dsn)
        setup.autocommit = True
        try:
            with setup.cursor() as cur:
                _reset_base_schema(cur)
                _apply_058_to_060(cur)
                run_id = _insert_run(cur, platform="instagram", is_test=True)
                _link_run(cur, run_id, f"https://instagram.com/reel/CONC-{mode}/", "instagram")
                t24 = ANCHOR + timedelta(hours=24)
                cur.execute(
                    "SELECT id, lease_token FROM public.claim_due_prediction_checkpoint('w1', 1800, %s)",
                    (t24,),
                )
                job_id, token = cur.fetchone()
        finally:
            setup.close()

        conn1 = psycopg2.connect(dsn)
        conn1.autocommit = False
        conn2 = psycopg2.connect(dsn)
        conn2.autocommit = False
        result2: list[tuple] = []
        try:
            cur1 = conn1.cursor()
            cur1.execute("SELECT id FROM public.prediction_runs WHERE id = %s FOR UPDATE", (run_id,))

            def _worker():
                try:
                    cur2 = conn2.cursor()
                    if mode == "complete":
                        cur2.execute(
                            "SELECT ok, reason FROM public.complete_prediction_checkpoint_job(%s, %s, 1, %s, 1500, 10, 2, 1, 5, NULL, NULL, NULL, %s)",
                            (job_id, token, t24, t24 + timedelta(seconds=5)),
                        )
                    else:
                        cur2.execute(
                            "SELECT ok, reason FROM public.fail_prediction_checkpoint_job(%s, %s, 1, 'err', 'msg', true, NULL, NULL, %s)",
                            (job_id, token, t24 + timedelta(seconds=5)),
                        )
                    result2.append(("ok", cur2.fetchone()))
                    conn2.commit()
                except Exception as exc:
                    result2.append(("err", type(exc).__name__, str(exc)))
                    conn2.rollback()

            worker_thread = threading.Thread(target=_worker)
            worker_thread.start()
            time.sleep(0.25)

            cur1.execute("SELECT * FROM public.unlink_prediction_post(%s, false)", (run_id,))
            conn1.commit()
            worker_thread.join(timeout=10)
            assert not worker_thread.is_alive()
            assert len(result2) == 1
            assert result2[0][0] == "ok", f"deadlock or error in {mode}: {result2[0]}"
            assert result2[0][1] == (False, "not_running")
        finally:
            conn1.close()
            conn2.close()


def test_complete_rpc_matches_error_pct_cases_engagement_with_saves_and_rejects_null_published_at():
    dsn = _require_disposable_local_dsn()
    cases_path = Path(__file__).resolve().parents[2] / "shared" / "error_pct_cases.json"
    cases = json.loads(cases_path.read_text(encoding="utf-8"))["cases"]

    conn = psycopg2.connect(dsn)
    conn.autocommit = True
    try:
        with conn.cursor() as cur:
            _reset_base_schema(cur)
            _apply_058_to_060(cur)

            null_pub_run = _insert_run(cur, platform="instagram", is_test=True)
            with pytest.raises(psycopg2.Error, match="published_at is required"):
                cur.execute(
                    "SELECT * FROM public.link_prediction_post(%s, %s, NULL, NULL, '[]'::jsonb)",
                    (null_pub_run, "https://instagram.com/reel/NULLPUB/"),
                )

            t24 = ANCHOR + timedelta(hours=24)
            for idx, case in enumerate(cases):
                run_id = str(uuid.uuid4())
                cur.execute(
                    """
                    INSERT INTO public.prediction_runs (id, platform, run_type, is_test, p25_views, p50_views, p75_views, confidence_score)
                    VALUES (%s, 'instagram', 'automated_post_qc', true, %s, %s, %s, 0.850)
                    """,
                    (run_id, case["p25"], case["p50"], case["p75"]),
                )
                _link_run(cur, run_id, f"https://instagram.com/reel/ERR{idx}/", "instagram")
                cur.execute(
                    "SELECT id, lease_token FROM public.claim_due_prediction_checkpoint('w1', 1800, %s)",
                    (t24,),
                )
                job_id, token = cur.fetchone()
                cur.execute(
                    """
                    SELECT ok, actual_id
                    FROM public.complete_prediction_checkpoint_job(
                        %s, %s, 1, %s, %s, 100, 20, 5, 25, NULL, NULL, NULL, %s
                    )
                    """,
                    (job_id, token, t24, case["actual"], t24 + timedelta(seconds=5)),
                )
                ok, actual_id = cur.fetchone()
                assert ok is True
                cur.execute(
                    "SELECT error_pct, within_predicted_range, actual_engagement_rate FROM public.prediction_actuals WHERE id = %s",
                    (actual_id,),
                )
                got_error, got_within, got_eng = cur.fetchone()
                assert float(got_error) == case["error"], f"case={case} got={got_error}"
                assert got_within is case["within"], f"case={case} got={got_within}"
                expected_eng = min(99.9999, round((100 + 20 + 5 + 25) / float(case["actual"]), 4)) if case["actual"] > 0 else 0.0
                assert float(got_eng) == expected_eng

            cur.execute("ALTER TABLE public.prediction_runs ALTER COLUMN p50_views DROP NOT NULL")
            mid_run = str(uuid.uuid4())
            cur.execute(
                """
                INSERT INTO public.prediction_runs (id, platform, run_type, is_test, p25_views, p50_views, p75_views, confidence_score)
                VALUES (%s, 'instagram', 'automated_post_qc', true, 800, NULL, 1200, 0.850)
                """,
                (mid_run,),
            )
            _link_run(cur, mid_run, "https://instagram.com/reel/MIDP50/", "instagram")
            cur.execute(
                "SELECT id, lease_token FROM public.claim_due_prediction_checkpoint('w1', 1800, %s)",
                (t24,),
            )
            job_id, token = cur.fetchone()
            cur.execute(
                """
                SELECT ok, actual_id
                FROM public.complete_prediction_checkpoint_job(
                    %s, %s, 1, %s, 1200, 0, 0, 0, 0, NULL, NULL, NULL, %s
                )
                """,
                (job_id, token, t24, t24 + timedelta(seconds=5)),
            )
            ok, actual_id = cur.fetchone()
            assert ok is True
            cur.execute("SELECT error_pct FROM public.prediction_actuals WHERE id = %s", (actual_id,))
            assert float(cur.fetchone()[0]) == 20.0
    finally:
        conn.close()


def test_migration_061_up_rerun_and_down_refusal():
    dsn = _require_disposable_local_dsn()
    conn = psycopg2.connect(dsn)
    conn.autocommit = True
    try:
        with conn.cursor() as cur:
            _reset_base_schema(cur)
            _apply_058_to_060(cur)

            up_sql = (DB_DIR / "migration_061_unique_automated_prediction_run_per_job_platform.sql").read_text(encoding="utf-8")
            down_sql = (DB_DIR / "migration_061_unique_automated_prediction_run_per_job_platform_down.sql").read_text(encoding="utf-8")

            cur.execute(up_sql)
            cur.execute(up_sql)

            cur.execute("SELECT 1 FROM pg_indexes WHERE indexname = 'uq_prediction_runs_automated_job_id'")
            assert cur.fetchone() is None
            cur.execute("SELECT 1 FROM pg_indexes WHERE indexname = 'uq_prediction_runs_automated_job_platform'")
            assert cur.fetchone() is not None

            shared_job_id = str(uuid.uuid4())
            tt_id = _insert_run(cur, platform="tiktok", job_id=shared_job_id)
            ig_id = _insert_run(cur, platform="instagram", job_id=shared_job_id)
            fb_id = _insert_run(cur, platform="facebook", job_id=shared_job_id)
            assert len({tt_id, ig_id, fb_id}) == 3

            with pytest.raises(psycopg2.Error):
                _insert_run(cur, platform="tiktok", job_id=shared_job_id)
            cur.execute("ROLLBACK")

            with pytest.raises(psycopg2.Error, match="Refusing to roll back migration_061"):
                cur.execute(down_sql)
            cur.execute("ROLLBACK")

            cur.execute("DELETE FROM public.prediction_runs WHERE id IN (%s, %s)", (ig_id, fb_id))
            cur.execute(down_sql)

            cur.execute("SELECT 1 FROM pg_indexes WHERE indexname = 'uq_prediction_runs_automated_job_platform'")
            assert cur.fetchone() is None
            cur.execute("SELECT 1 FROM pg_indexes WHERE indexname = 'uq_prediction_runs_automated_job_id'")
            assert cur.fetchone() is not None

            cur.execute(up_sql)
            cur.execute("SELECT 1 FROM pg_indexes WHERE indexname = 'uq_prediction_runs_automated_job_platform'")
            assert cur.fetchone() is not None
    finally:
        conn.close()
