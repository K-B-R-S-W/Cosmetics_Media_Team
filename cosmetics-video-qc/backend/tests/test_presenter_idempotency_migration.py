from pathlib import Path


def test_presenter_idempotency_migration_is_atomic_and_replay_safe():
    sql = (Path(__file__).parents[1] / "db" / "migration_014_presenter_idempotency.sql").read_text(encoding="utf-8")
    assert "operation_key TEXT PRIMARY KEY" in sql
    assert "ON CONFLICT (operation_key) DO NOTHING" in sql
    assert "GET DIAGNOSTICS inserted_count = ROW_COUNT" in sql
    assert "sample_count = sample_count + 1" in sql
    assert "status IN ('pending', 'recoverable_error')" in sql
    assert "SECURITY DEFINER" in sql
    assert "SET search_path = public, pg_temp" in sql
    assert "replace(p_cluster_id::text, '-', '')" in sql
    assert "left(p_cluster_id::text, 6)" not in sql
    assert "complete_presenter_registration" in sql
