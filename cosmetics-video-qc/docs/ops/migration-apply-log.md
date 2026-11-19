# Migration apply log

| Time (UTC) | Migration | SHA-256 | Result | Rollback |
| --- | --- | --- | --- | --- |
| 2026-11-19T07:39:00Z | read-only catalog inventory | n/a | Project ref `agogyqzejgtdtilwyxci`; RLS on every public base table, zero policies; 009 index present and zero duplicate groups; 011 `storage.buckets` empty; all 024 indexes absent | n/a |
| 2026-11-19T07:42:00Z | migration_025_applied_migrations.sql | fbb2074b8d37445bf8d258fb0e58e62168eda3b22ed374edbdc0f4532fe8b3f6 | **APPLIED** in one transaction; RLS on, anon/authenticated SELECT false, service_role access | `migration_025_applied_migrations_down.sql` |
| 2026-11-19T07:42:38Z–07:42:46Z | 001–006, 008, 010, 012, 014–023 backfill | sha256 of each file (matches the ledger row) | Backfilled catalog-proven rows only; 007/009/011 handled separately; 024 not inserted | n/a (ledger record only) |
| 2026-11-19T07:42:58Z | migration_007_rls_lockdown.sql | 9691b76326401067786783a9893d241d4068b961bcee26e3da259fdc53253060 | Recorded: RLS enabled on every public base table, zero public policies, anon probe 401/42501 | n/a (no down file) |
| 2026-11-19T07:42:59Z | migration_009_ads_dedup.sql | ee1337754d6f549b2bc85985b193dfabc2b4812d5f1e8513a06f96561a237db6 | Recorded as applied-in-effect: index `uq_competitor_ads_platform_archive` exists, zero duplicate `(platform, ad_archive_id)` groups; SQL not executed | `migration_009_ads_dedup_down.sql` |
| 2026-11-19T07:43:00Z | migration_011_storage_buckets_private.sql | 8f0bd5831bffd371f4684747dc2a7abc59813784b79c2083a527b28f5346ea0a | Recorded as no-op: `storage.buckets` count 0; storage schema untouched | n/a (no storage change) |
| 2026-11-19T07:43:20Z | 024 pre-apply EXPLAIN (ANALYZE, BUFFERS) | a84e9de144666dc46ef8a39e1ccb308e44ffa66b507fc1595b8f0a880a851c5e | posted_at seq scan+sort 1,786 rows **320.6 ms**; ads seq scan+sort 473 rows **34.3 ms**; likes 3.3 ms; post_date 16.2 ms | n/a (read-only) |
| 2026-11-19T07:43:58Z | migration_024_competitor_page_indexes.sql | a84e9de144666dc46ef8a39e1ccb308e44ffa66b507fc1595b8f0a880a851c5e | **APPLIED** in one transaction; all nine indexes exist. Post-apply pages: posted 0.328 ms, ads 0.568 ms, likes 0.573 ms, post_date 0.099 ms | `migration_024_competitor_page_indexes_down.sql` |

Notes:
- No destructive migration was executed. 009 was verified and recorded, not run.
- The `auth` and `storage` schemas were not modified. The only storage query was
  a read-only `count(*)`.
- `apply-one` used `backend/db/migrate.py`; the 025 and 024 rows carry
  `applied_by = DEATHSEC` and the file checksum.
