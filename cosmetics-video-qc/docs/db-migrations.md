# Database migrations

Production Supabase is in Singapore. SQL migrations are applied **by hand**, in
numeric order, under the standing DB rule: additive/idempotent only, inside a
transaction, ledger-backed.

## Access

The migration runner needs a **Postgres DDL connection**, not the REST API:
set `SUPABASE_DB_URL` or `DATABASE_URL` to the production database connection
(direct or pooler) for the project. The service-role key alone cannot run DDL.
Never print or commit the connection string.

Confirm the project ref separately (the worker logs it via
`worker.runner.supabase_project_ref()` and the startup line
`project=<ref>`). The ref is a hostname label, not a secret.

## Check status

```bash
cd cosmetics-video-qc/backend
python -m db.migrate --status
```

This reads `public.applied_migrations` and the catalog (tables, columns,
indexes, functions), then prints one row per migration with ledger state,
catalog state and a destructive-statement marker. The 30 s timeout on a bad
connection is not a substitute for reviewing the output.

If the ledger does not exist yet, `--status` still reports catalog evidence.

## Apply

```bash
# default is a dry run: prints pending migrations and safety markers, connects to nothing
python -m db.migrate

# apply the ledger migration only
python -m db.migrate --bootstrap-ledger

# record only migrations whose parsed objects all exist (review output first)
python -m db.migrate --backfill

# apply pending additive/idempotent migrations in numeric order
python -m db.migrate --apply
```

`--apply` refuses any migration that contains `DROP`, `TRUNCATE`, `ALTER COLUMN
TYPE`, `ADD CONSTRAINT`, or `DELETE`/`UPDATE` without a narrow `WHERE`, and
refuses `CREATE TABLE`/`ADD COLUMN`/`CREATE INDEX` without `IF NOT EXISTS`.
Each migration runs in its own transaction; the sha256 checksum is inserted into
`public.applied_migrations` in the same transaction. A checksum mismatch is
reported and never overwritten.

If a migration is already listed, it is skipped. Never delete or rewrite a
ledger row to force a re-apply.

## Destructive changes

Stop and ask before applying anything with a destructive statement. Roll back
only with the matching `_down.sql` file, by hand, after checking the ledger and
taking a backup. `migration_025_applied_migrations_down.sql` drops the ledger
and is itself destructive.

## Current state (P-DBSYNC, 2026-11-19)

- The ledger migration `migration_025_applied_migrations.sql` has been written
  but **not applied**: this environment has only the Supabase REST service-role
  key, no Postgres DDL connection, and no Supabase access token.
- `migration_009_ads_dedup.sql` is **not applied** (its
  `competitor_ads_dedup_backup_009` table is absent) and is **destructive**
  (unbounded dedup UPDATE/DELETE plus a unique constraint). It needs your
  decision before it is applied, and it is older than the already-applied 010.
- `migration_024_competitor_page_indexes.sql` is **deferred**. It can only be
  justified after the P-PERF EXPLAIN queries show a real cost (sequential scan
  plus sort over >20k rows or >20 ms). Those plans need the Postgres connection.
- See `docs/ops/migration-apply-log.md` for the read-only inventory action and
  the exact access gap.
- The migration scripts `001–008`, `010`, `012`, `014–023` have observable
  tables/columns/functions present; `007` passed the anon-permission probe but
  its policies are not observable through REST; `011` touches storage and was
  not inspected; `024`/`025` are not applied.
