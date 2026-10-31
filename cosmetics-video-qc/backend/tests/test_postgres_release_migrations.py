import os
from pathlib import Path

import psycopg2
import pytest
from psycopg2.extras import Json


DB_DIR = Path(__file__).resolve().parents[1] / "db"


@pytest.mark.skipif(not os.getenv("TEST_POSTGRES_DSN"), reason="requires disposable TEST_POSTGRES_DSN")
def test_release_migrations_execute_and_preserve_idempotency_and_pause_barrier():
    connection = psycopg2.connect(os.environ["TEST_POSTGRES_DSN"])
    connection.autocommit = True
    try:
        with connection.cursor() as cursor:
            cursor.execute("""
                DO $$ BEGIN
                    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
                    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
                    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
                END $$;
                DROP TABLE IF EXISTS admin_auth_rate_limits, prediction_actuals, prediction_runs,
                    competitor_ads, presenter_operations, presenter_clusters, analysis_jobs,
                    scraper_runs, settings CASCADE;
                CREATE TABLE presenter_clusters (
                    id UUID PRIMARY KEY, cluster_label TEXT UNIQUE NOT NULL, sample_count INTEGER NOT NULL DEFAULT 0,
                    avg_views BIGINT DEFAULT 0, median_views BIGINT DEFAULT 0, avg_engagement NUMERIC DEFAULT 0,
                    confidence NUMERIC DEFAULT 0.5, updated_at TIMESTAMPTZ DEFAULT NOW()
                );
                CREATE TABLE settings (key TEXT PRIMARY KEY, value JSONB NOT NULL);
                CREATE TABLE analysis_jobs (
                    id UUID PRIMARY KEY, status TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW(),
                    worker_id TEXT, started_at TIMESTAMPTZ, heartbeat_at TIMESTAMPTZ,
                    current_stage TEXT, progress_pct INTEGER, error_message TEXT,
                    completed_at TIMESTAMPTZ, updated_at TIMESTAMPTZ DEFAULT NOW()
                );
                CREATE TABLE scraper_runs (
                    id UUID PRIMARY KEY, status TEXT NOT NULL, started_at TIMESTAMPTZ,
                    worker_id TEXT, run_type TEXT, platform TEXT
                );
                CREATE TABLE prediction_runs (
                    id UUID PRIMARY KEY, published_post_url TEXT, published_platform_post_id TEXT,
                    published_at TIMESTAMPTZ, post_linked_at TIMESTAMPTZ, is_link_locked BOOLEAN DEFAULT false
                );
                CREATE TABLE prediction_actuals (
                    id UUID PRIMARY KEY, prediction_run_id UUID NOT NULL REFERENCES prediction_runs(id) ON DELETE CASCADE
                );
                CREATE TABLE competitor_ads (
                    id UUID PRIMARY KEY, competitor_name TEXT NOT NULL, platform TEXT NOT NULL, ad_archive_id TEXT
                );
            """)
            cursor.execute((DB_DIR / "migration_014_presenter_idempotency.sql").read_text(encoding="utf-8"))
            cursor.execute((DB_DIR / "migration_015_atomic_deploy_claim_gate.sql").read_text(encoding="utf-8"))
            cursor.execute((DB_DIR / "migration_016_atomic_prediction_unlink.sql").read_text(encoding="utf-8"))
            cursor.execute((DB_DIR / "migration_017_release_a_followup_hardening.sql").read_text(encoding="utf-8"))
            cursor.execute((DB_DIR / "migration_018_analysis_job_cancellation.sql").read_text(encoding="utf-8"))

            cluster_id = "11111111-1111-1111-1111-111111111111"
            cursor.execute(
                "INSERT INTO presenter_clusters(id, cluster_label, sample_count) VALUES (%s, 'test', 0)",
                (cluster_id,),
            )
            cursor.execute("SELECT sample_count FROM record_presenter_match('attempt-1', %s)", (cluster_id,))
            assert cursor.fetchone()[0] == 1

            pending_cluster_id = "11111111-1111-1111-1111-111111111112"
            cursor.execute(
                "INSERT INTO presenter_operations(operation_key, presenter_cluster_id, status, sample_counted) "
                "VALUES ('pending-attempt', %s, 'pending', false)",
                (pending_cluster_id,),
            )
            cursor.execute("SELECT sample_count FROM record_presenter_match('pending-attempt', %s)", (pending_cluster_id,))
            assert cursor.fetchone()[0] == 1
            cursor.execute("SELECT status, sample_counted FROM presenter_operations WHERE operation_key='pending-attempt'")
            assert cursor.fetchone() == ("completed", True)

            registration_cluster_id = "11111111-1111-1111-1111-111111111113"
            cursor.execute(
                "INSERT INTO presenter_operations(operation_key, presenter_cluster_id, status, sample_counted) "
                "VALUES ('registration-attempt', %s, 'pending', false)",
                (registration_cluster_id,),
            )
            cursor.execute(
                "SELECT sample_count FROM complete_presenter_registration('registration-attempt', %s)",
                (registration_cluster_id,),
            )
            assert cursor.fetchone()[0] == 1
            cursor.execute(
                "SELECT sample_count FROM complete_presenter_registration('registration-attempt', %s)",
                (registration_cluster_id,),
            )
            assert cursor.fetchone()[0] == 1
            cursor.execute("SELECT sample_count FROM record_presenter_match('attempt-1', %s)", (cluster_id,))
            assert cursor.fetchone()[0] == 1

            job_id = "22222222-2222-2222-2222-222222222222"
            run_id = "33333333-3333-3333-3333-333333333333"
            cursor.execute("INSERT INTO analysis_jobs(id, status) VALUES (%s, 'queued')", (job_id,))
            cursor.execute("INSERT INTO scraper_runs(id, status) VALUES (%s, 'queued')", (run_id,))
            cursor.execute("INSERT INTO settings(key, value) VALUES ('__system_deploy_paused', '{\"paused\": true}')")
            cursor.execute("SELECT id FROM claim_next_processing_job('worker')")
            assert cursor.fetchone() is None
            cursor.execute("SELECT id FROM claim_next_scraper_run('worker')")
            assert cursor.fetchone() is None
            cursor.execute("UPDATE settings SET value='{\"paused\": false}' WHERE key='__system_deploy_paused'")
            cursor.execute("SELECT id FROM claim_next_processing_job('worker')")
            assert str(cursor.fetchone()[0]) == job_id
            cursor.execute("SELECT status FROM cancel_analysis_job(%s)", (job_id,))
            assert cursor.fetchone()[0] == "cancelled"
            cursor.execute("SELECT status, current_stage, completed_at IS NOT NULL FROM analysis_jobs WHERE id=%s", (job_id,))
            assert cursor.fetchone() == ("cancelled", "cancelled", True)
            cursor.execute("SELECT id FROM cancel_analysis_job(%s)", (job_id,))
            assert cursor.fetchone() is None
            cursor.execute("SELECT id FROM claim_next_scraper_run('worker')")
            assert str(cursor.fetchone()[0]) == run_id

            prediction_id = "44444444-4444-4444-4444-444444444444"
            actual_id = "55555555-5555-5555-5555-555555555555"
            cursor.execute(
                "INSERT INTO prediction_runs(id, published_post_url, post_linked_at, is_link_locked) "
                "VALUES (%s, 'https://example.test/post', NOW(), true)",
                (prediction_id,),
            )
            cursor.execute("INSERT INTO prediction_actuals(id, prediction_run_id) VALUES (%s, %s)", (actual_id, prediction_id))
            cursor.execute("SELECT previous_url, actuals_deleted FROM unlink_prediction_post(%s, true)", (prediction_id,))
            assert cursor.fetchone() == ("https://example.test/post", 1)
            cursor.execute("SELECT published_post_url, is_link_locked FROM prediction_runs WHERE id=%s", (prediction_id,))
            assert cursor.fetchone() == (None, False)

            ad_one = "66666666-6666-6666-6666-666666666666"
            ad_two = "77777777-7777-7777-7777-777777777777"
            cursor.execute(
                "INSERT INTO competitor_ads(id, competitor_name, platform) VALUES (%s, 'Brand A', 'meta'), (%s, 'Brand B', 'meta')",
                (ad_one, ad_two),
            )
            broken_mapping = [
                {"row_id": ad_one, "competitor_name": "brand a", "platform": "meta", "old_identity": None, "new_identity": "derived_one"},
                {"row_id": ad_two, "competitor_name": "brand b", "platform": "meta", "old_identity": "wrong", "new_identity": "derived_two"},
            ]
            with pytest.raises(psycopg2.Error):
                cursor.execute("SELECT apply_competitor_ad_identity_backfill(%s::jsonb)", (Json(broken_mapping),))
            cursor.execute("SELECT count(*) FROM competitor_ads WHERE ad_archive_id IS NOT NULL")
            assert cursor.fetchone()[0] == 0

            for attempt in range(1, 6):
                cursor.execute("SELECT allowed FROM record_admin_auth_attempt(%s, false)", ("a" * 64,))
                assert cursor.fetchone()[0] == (attempt < 5)
            cursor.execute("SELECT allowed FROM record_admin_auth_attempt(%s, true)", ("a" * 64,))
            assert cursor.fetchone()[0] is False

            cursor.execute((DB_DIR / "migration_018_analysis_job_cancellation_down.sql").read_text(encoding="utf-8"))
            cursor.execute((DB_DIR / "migration_016_atomic_prediction_unlink_down.sql").read_text(encoding="utf-8"))
            cursor.execute((DB_DIR / "migration_015_atomic_deploy_claim_gate_down.sql").read_text(encoding="utf-8"))
            cursor.execute((DB_DIR / "migration_014_presenter_idempotency_down.sql").read_text(encoding="utf-8"))
    finally:
        connection.close()
