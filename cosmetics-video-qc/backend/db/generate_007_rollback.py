"""Generate an exact, snapshot-based rollback before applying migration 007."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
from pathlib import Path

import psycopg2

from worker.subprocess_flags import no_window_creationflags


def quote_ident(value: str) -> str:
    return '"' + value.replace('"', '""') + '"'


def git_worktree_root(path: Path) -> Path:
    output = subprocess.run(
        ["git", "rev-parse", "--show-toplevel"],
        cwd=path,
        check=True,
        capture_output=True,
        text=True,
        creationflags=no_window_creationflags(),
    ).stdout.strip()
    return Path(output).resolve()


def ensure_outputs_outside_worktree(outputs: tuple[Path, ...], worktree: Path) -> None:
    resolved_worktree = worktree.resolve()
    for output in outputs:
        resolved = output.resolve()
        if resolved == resolved_worktree or resolved_worktree in resolved.parents:
            raise ValueError("rollback evidence must be written outside the Git worktree")


def render_rollback(snapshot: dict) -> str:
    lines = ["BEGIN;"]
    lines.extend([
        "REVOKE ALL ON SCHEMA public FROM PUBLIC, anon, authenticated, service_role;",
        "REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated, service_role;",
        "REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated, service_role;",
        "REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated, service_role;",
        "DO $drop_policies$ DECLARE item RECORD; BEGIN "
        "FOR item IN SELECT schemaname, tablename, policyname FROM pg_policies WHERE schemaname = 'public' LOOP "
        "EXECUTE format('DROP POLICY %I ON %I.%I', item.policyname, item.schemaname, item.tablename); "
        "END LOOP; END $drop_policies$;",
    ])
    for owner in snapshot.get("default_owners", []):
        for kind in ("TABLES", "SEQUENCES", "FUNCTIONS"):
            lines.append(
                f"ALTER DEFAULT PRIVILEGES FOR ROLE {quote_ident(owner)} IN SCHEMA public "
                f"REVOKE ALL ON {kind} FROM PUBLIC, anon, authenticated, service_role;"
            )
    for table in snapshot["tables"]:
        action = "ENABLE" if table["rls"] else "DISABLE"
        lines.append(f'ALTER TABLE {quote_ident(table["schema"])}.{quote_ident(table["name"])} {action} ROW LEVEL SECURITY;')
        force = "FORCE" if table["force_rls"] else "NO FORCE"
        lines.append(f'ALTER TABLE {quote_ident(table["schema"])}.{quote_ident(table["name"])} {force} ROW LEVEL SECURITY;')
    for policy in snapshot.get("policies", []):
        lines.append(policy)
    for acl in snapshot["acls"]:
        lines.append(acl)
    for acl in snapshot["default_acls"]:
        lines.append(acl)
    lines.append("COMMIT;")
    return "\n".join(lines) + "\n"


def take_snapshot(connection) -> dict:
    with connection.cursor() as cur:
        cur.execute("""
            SELECT n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity
            FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='public' AND c.relkind IN ('r','p') ORDER BY c.relname
        """)
        tables = [{"schema": r[0], "name": r[1], "rls": r[2], "force_rls": r[3]} for r in cur.fetchall()]
        cur.execute("""
            SELECT format('CREATE POLICY %I ON %I.%I AS %s FOR %s TO %s%s%s;',
                pol.polname, ns.nspname, cls.relname,
                CASE WHEN pol.polpermissive THEN 'PERMISSIVE' ELSE 'RESTRICTIVE' END,
                CASE pol.polcmd WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT'
                    WHEN 'w' THEN 'UPDATE' WHEN 'd' THEN 'DELETE' ELSE 'ALL' END,
                (SELECT string_agg(CASE WHEN role_oid=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(role_oid)) END, ', ')
                 FROM unnest(pol.polroles) role_oid),
                CASE WHEN pol.polqual IS NULL THEN '' ELSE format(' USING (%s)', pg_get_expr(pol.polqual, pol.polrelid)) END,
                CASE WHEN pol.polwithcheck IS NULL THEN '' ELSE format(' WITH CHECK (%s)', pg_get_expr(pol.polwithcheck, pol.polrelid)) END)
            FROM pg_policy pol
            JOIN pg_class cls ON cls.oid=pol.polrelid
            JOIN pg_namespace ns ON ns.oid=cls.relnamespace
            WHERE ns.nspname='public'
            ORDER BY cls.relname, pol.polname
        """)
        policies = [r[0] for r in cur.fetchall()]
        cur.execute("""
            SELECT format('GRANT %s ON %s %I.%I TO %s%s;',
                a.privilege_type,
                CASE WHEN c.relkind='S' THEN 'SEQUENCE' ELSE 'TABLE' END,
                n.nspname, c.relname,
                CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END,
                CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
            FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault(
                CASE WHEN c.relkind='S' THEN 'S'::"char" ELSE 'r'::"char" END, c.relowner))) a
            WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S')
            UNION ALL
            SELECT format('GRANT %s ON FUNCTION %I.%I(%s) TO %s%s;',
                a.privilege_type, n.nspname, p.proname, pg_get_function_identity_arguments(p.oid),
                CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END,
                CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
            FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
            CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
            WHERE n.nspname='public'
            UNION ALL
            SELECT format('GRANT %s ON SCHEMA %I TO %s%s;',
                a.privilege_type, n.nspname,
                CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END,
                CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
            FROM pg_namespace n
            CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) a
            WHERE n.nspname='public'
            ORDER BY 1
        """)
        acls = [r[0] for r in cur.fetchall()]
        cur.execute("""
            SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT %s ON %s TO %s%s;',
                          owner.rolname, n.nspname, privilege_type,
                          CASE d.defaclobjtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' WHEN 'f' THEN 'FUNCTIONS' END,
                          CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE quote_ident(grantee.rolname) END,
                          CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
            FROM pg_default_acl d JOIN pg_roles owner ON owner.oid=d.defaclrole
            JOIN pg_namespace n ON n.oid=d.defaclnamespace
            CROSS JOIN LATERAL aclexplode(d.defaclacl) a
            LEFT JOIN pg_roles grantee ON grantee.oid=a.grantee
            WHERE n.nspname='public' AND d.defaclobjtype IN ('r','S','f')
            ORDER BY owner.rolname, d.defaclobjtype, grantee.rolname
        """)
        default_acls = [r[0] for r in cur.fetchall()]
        cur.execute("""
            SELECT DISTINCT owner_name FROM (
                SELECT pg_get_userbyid(c.relowner) AS owner_name, c.relowner AS owner_oid
                FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
                UNION ALL
                SELECT pg_get_userbyid(p.proowner), p.proowner
                FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
                UNION ALL
                SELECT pg_get_userbyid(d.defaclrole), d.defaclrole
                FROM pg_default_acl d JOIN pg_namespace n ON n.oid=d.defaclnamespace WHERE n.nspname='public'
            ) owners
            WHERE pg_has_role(current_user, owner_oid, 'MEMBER')
            UNION SELECT current_user ORDER BY 1
        """)
        default_owners = [r[0] for r in cur.fetchall()]
    return {"tables": tables, "policies": policies, "acls": acls, "default_acls": default_acls, "default_owners": default_owners}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--dsn-env",
        default="ROLLBACK_DATABASE_DSN",
        help="name of the protected environment variable containing the PostgreSQL DSN",
    )
    parser.add_argument("--snapshot", type=Path, required=True)
    parser.add_argument("--sql", type=Path, required=True)
    parser.add_argument("--overwrite", action="store_true")
    args = parser.parse_args()
    dsn = os.getenv(args.dsn_env, "").strip()
    if not dsn:
        parser.error(f"required DSN environment variable is not set: {args.dsn_env}")
    worktree = git_worktree_root(Path(__file__).resolve().parent)
    manifest_path = args.snapshot.with_suffix(args.snapshot.suffix + ".sha256.json")
    outputs = (args.snapshot.resolve(), args.sql.resolve(), manifest_path.resolve())
    try:
        ensure_outputs_outside_worktree(outputs, worktree)
    except ValueError as exc:
        parser.error(str(exc))
    for output in outputs:
        if output.exists() and not args.overwrite:
            parser.error(f"refusing to overwrite existing output: {output}")
        output.parent.mkdir(parents=True, exist_ok=True)
    with psycopg2.connect(dsn) as connection:
        snapshot = take_snapshot(connection)
    snapshot_content = json.dumps(snapshot, indent=2, sort_keys=True) + "\n"
    sql_content = render_rollback(snapshot)
    args.snapshot.write_text(snapshot_content, encoding="utf-8")
    args.sql.write_text(sql_content, encoding="utf-8")
    manifest_path.write_text(json.dumps({
        args.snapshot.name: hashlib.sha256(snapshot_content.encode()).hexdigest(),
        args.sql.name: hashlib.sha256(sql_content.encode()).hexdigest(),
    }, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
