import pytest

from db.generate_007_rollback import ensure_outputs_outside_worktree, quote_ident, render_rollback


def test_rollback_renderer_preserves_rls_flags_and_acl_statements():
    snapshot = {
        "tables": [{"schema": "public", "name": "odd\"name", "rls": False, "force_rls": True}],
        "policies": ['CREATE POLICY "read" ON "public"."odd""name" FOR SELECT TO PUBLIC;'],
        "acls": ["GRANT SELECT ON public.videos TO anon;"],
        "default_acls": ["ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT ON TABLES TO anon;"],
    }
    sql = render_rollback(snapshot)
    assert 'ALTER TABLE "public"."odd""name" DISABLE ROW LEVEL SECURITY;' in sql
    assert "FORCE ROW LEVEL SECURITY" in sql
    assert snapshot["acls"][0] in sql
    assert snapshot["policies"][0] in sql
    assert quote_ident('a"b') == '"a""b"'


def test_rollback_outputs_must_be_outside_actual_git_worktree(tmp_path):
    worktree = tmp_path / "repository"
    worktree.mkdir()
    with pytest.raises(ValueError, match="outside the Git worktree"):
        ensure_outputs_outside_worktree((worktree / "NOW" / "rollback.sql",), worktree)
    ensure_outputs_outside_worktree((tmp_path / "evidence" / "rollback.sql",), worktree)


def test_rollback_cli_reads_dsn_from_environment_not_plain_argument():
    source = (__import__("pathlib").Path(__file__).parents[1] / "db" / "generate_007_rollback.py").read_text(encoding="utf-8")
    assert 'parser.add_argument("--dsn",' not in source
    assert 'default="ROLLBACK_DATABASE_DSN"' in source
