from pathlib import Path


DB_DIR = Path(__file__).resolve().parents[1] / "db"


def test_canonical_schema_has_no_client_role_all_grants():
    schema = (DB_DIR / "supabase_schema.sql").read_text(encoding="utf-8")
    assert "GRANT ALL ON ALL TABLES IN SCHEMA public TO postgres, anon" not in schema
    assert "REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated" in schema
    assert "ENABLE ROW LEVEL SECURITY" in schema
    assert schema.lstrip().startswith("--") and "BEGIN;" in schema[:500]
    assert schema.rstrip().endswith("COMMIT;")
    assert "pg_default_acl" in schema


def test_reclaim_functions_are_security_definer_and_role_restricted():
    migration = (DB_DIR / "migration_008_job_attempts.sql").read_text(encoding="utf-8")
    for name in ("begin_reclaim_processing_job", "adopt_waiting_reclaim", "finish_reclaim_processing_job"):
        assert f"FUNCTION public.{name}" in migration
        assert f"GRANT EXECUTE ON FUNCTION public.{name}" in migration
    assert migration.count("SECURITY DEFINER") == 3
    assert "current_stage = 'reclaim_cleanup', progress_pct = 0" in migration


def test_lockdown_probe_depends_on_default_privileges():
    migration = (DB_DIR / "migration_007_rls_lockdown.sql").read_text(encoding="utf-8")
    create_at = migration.index("CREATE TABLE public.__rls_lockdown_probe")
    verify_at = migration.index("DO $verify$")
    between = migration[create_at:verify_at]
    assert "REVOKE" not in between
    assert "pg_default_acl" in migration


def test_release_preflight_is_read_only_and_content_safe():
    sql = (DB_DIR / "preflight_release_readonly.sql").read_text(encoding="utf-8")
    normalized = sql.upper()
    assert "BEGIN TRANSACTION READ ONLY" in normalized
    assert normalized.rstrip().endswith("COMMIT;")
    for forbidden in ("INSERT INTO", "UPDATE PUBLIC", "DELETE FROM", "TRUNCATE ", "ALTER TABLE", "CREATE TABLE", "DROP TABLE"):
        assert forbidden not in normalized
    assert "SELECT * FROM PUBLIC.COMPETITOR_ADS" not in normalized
    assert "SETTINGS VALUES" not in normalized
    assert "to_regclass('supabase_migrations.schema_migrations')" in sql
    for required_object in (
        "record_presenter_match(text,uuid)",
        "complete_presenter_registration(text,uuid)",
        "apply_competitor_ad_identity_backfill(jsonb)",
        "record_admin_auth_attempt(text,boolean)",
        "cancel_analysis_job(uuid)",
        "admin_auth_rate_limits",
    ):
        assert required_object in sql
    assert "/table/row/row_count/text()" in sql


def test_atomic_prediction_unlink_is_service_role_only():
    sql = (DB_DIR / "migration_016_atomic_prediction_unlink.sql").read_text(encoding="utf-8")
    assert "FOR UPDATE" in sql
    assert "DELETE FROM public.prediction_actuals" in sql
    assert "SECURITY DEFINER" in sql
    assert "SET search_path = public, pg_temp" in sql
    assert "REVOKE ALL ON FUNCTION public.unlink_prediction_post(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated" in sql
    assert "GRANT EXECUTE ON FUNCTION public.unlink_prediction_post(UUID, BOOLEAN) TO service_role" in sql
    assert sql.lstrip().startswith("-- Atomically")
    assert "BEGIN;" in sql[:120]
    assert sql.rstrip().endswith("COMMIT;")


def test_followup_hardening_migration_is_atomic_and_restricted():
    sql = (DB_DIR / "migration_017_release_a_followup_hardening.sql").read_text(encoding="utf-8")
    assert sql.startswith("BEGIN;")
    assert sql.rstrip().endswith("COMMIT;")
    for function in (
        "record_presenter_match",
        "complete_presenter_registration",
        "apply_competitor_ad_identity_backfill",
        "record_admin_auth_attempt",
        "unlink_prediction_post",
    ):
        assert f"FUNCTION public.{function}" in sql
    assert "status IN ('pending', 'recoverable_error')" in sql
    assert "pg_default_acl" in sql
    assert "FROM PUBLIC, anon, authenticated" in sql


def test_analysis_cancellation_migration_is_atomic_and_restricted():
    sql = (DB_DIR / "migration_018_analysis_job_cancellation.sql").read_text(encoding="utf-8")
    assert sql.startswith("BEGIN;")
    assert sql.rstrip().endswith("COMMIT;")
    assert "status IN ('queued', 'running', 'waiting')" in sql
    assert "status = 'cancelled'" in sql
    assert "SECURITY DEFINER" in sql
    assert "REVOKE ALL ON FUNCTION public.cancel_analysis_job(UUID) FROM PUBLIC, anon, authenticated" in sql
    assert "GRANT EXECUTE ON FUNCTION public.cancel_analysis_job(UUID) TO service_role" in sql


def test_claim_gate_migration_checks_pause_inside_both_atomic_claims():
    sql = (DB_DIR / "migration_015_atomic_deploy_claim_gate.sql").read_text(encoding="utf-8")
    assert "claim_next_processing_job" in sql
    assert "claim_next_scraper_run" in sql
    assert sql.count("__system_deploy_paused") >= 4
    assert sql.count("FOR UPDATE SKIP LOCKED") == 2
    assert sql.count("AND NOT EXISTS") == 2
