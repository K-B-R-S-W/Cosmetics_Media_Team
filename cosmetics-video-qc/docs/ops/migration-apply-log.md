# Migration apply log

| Time (UTC) | Migration | SHA-256 | Result | Rollback |
| --- | --- | --- | --- | --- |
| 2026-11-19T07:00:34Z | read-only inventory (PostgREST OpenAPI) | n/a | Project ref `agogyqzejgtdtilwyxci`; 46 exposed tables read; `applied_migrations` absent; no DDL executed | n/a |
| 2026-11-19T07:00:34Z | read-only anon RLS probe | n/a | `anon` select on `competitor_posts` returned 401/42501 (permission denied), consistent with migration 007 | n/a |
| 2026-11-19T07:00:34Z | migration_009_ads_dedup.sql | ee1337754d6f549b2bc85985b193dfabc2b4812d5f1e8513a06f96561a237db6 | **NOT APPLIED** — `competitor_ads_dedup_backup_009` is absent; migration is destructive (dedup UPDATE/DELETE + unique constraint); needs decision | `migration_009_ads_dedup_down.sql` |
| 2026-11-19T07:00:34Z | migration_025_applied_migrations.sql | fbb2074b8d37445bf8d258fb0e58e62168eda3b22ed374edbdc0f4532fe8b3f6 | **NOT APPLIED** — no Postgres DDL connection or Supabase access token in this environment | `migration_025_applied_migrations_down.sql` (drops the ledger) |
| 2026-11-19T07:00:34Z | migration_024_competitor_page_indexes.sql | a84e9de144666dc46ef8a39e1ccb308e44ffa66b507fc1595b8f0a880a851c5e | **DEFERRED** — EXPLAIN plans require the same missing DDL connection | `migration_024_competitor_page_indexes_down.sql` |

No migration was applied by this session. The worker was not started and no
Fly/Apify/Gemini call was made.
