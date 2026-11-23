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

# record one migration proven applied by non-object evidence (RLS/index/no-op)
python -m db.migrate --record migration_007_rls_lockdown.sql --note "RLS + no policies"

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

## Current state (P-DBSYNC-APPLY, 2026-11-19)

- `public.applied_migrations` exists (migration 025 applied). RLS is on with no
  policies; `anon`/`authenticated` have no SELECT; `service_role` has access.
- `001–023` are recorded with their sha256 checksums. `007` was verified by RLS
  (`relrowsecurity` on every public base table, zero policies, anon probe 401);
  `009` was verified by index `uq_competitor_ads_platform_archive` and zero
  duplicate `(platform, ad_archive_id)` groups (the backup table is absent and
  the migration was **not** executed); `011` is recorded as a no-op because
  `storage.buckets` is empty. The `storage` schema was not modified.
- `024_competitor_page_indexes.sql` **was applied** after the P-PERF EXPLAIN
  checks showed real cost: `posted_at` seq scan + sort over 1,786 rows took
  **320.6 ms**, and the ads seq scan + sort over 473 rows took **34.3 ms**
  (both above the 20 ms threshold). After the nine indexes: posted page
  **0.328 ms** via `competitor_posts_posted_at_id_idx`, ads page **0.568 ms** via
  `competitor_ads_last_seen_captured_idx`, likes page **0.573 ms**. All nine
  indexes now exist.
- `025_applied_migrations.sql` is applied and recorded.
- The ledger is at 24 rows: 001–023 (except the missing 013) plus 024 and 025.

## Unreferenced tables (RUN 11 / F-14: documented, deliberately NOT dropped)

The following public tables exist in `backend/db/supabase_schema.sql` and are in RLS
lockdown, but **no production code reads or writes them**. They predate the current
pipeline and are kept because dropping a table is destructive and needs an explicit
owner decision.

| Table | Status |
| --- | --- |
| `model_providers` | reserved — provider metadata; today every provider is configured by env/settings |
| `analysis_artifacts` | reserved — superseded by `reports.full_report_json` |
| `error_events` | reserved — errors go to logs/Sentry, not to a table |
| `presenter_performance` | reserved — the presenter path computes performance on the fly |

Verification (no real query anywhere in `backend/**/*.py`, excluding tests and
`data/scratch`): `.table("<name>")`, `from_("<name>")`, `INSERT INTO <name>` and
`FROM public.<name>` all return zero matches for each of the four.

`analysis_stages` is **not** on that list: `worker/cleanup.py:12` deletes from it as
part of per-job cleanup, so it is live. `brand_rules` is a JSON key inside the
`app_rules` settings row, not a table, and is therefore not listed either.

If the owner wants them gone, the change is one additive-reviewed migration per table
with a matching `_down.sql`, applied by hand after a backup — not part of this run.
