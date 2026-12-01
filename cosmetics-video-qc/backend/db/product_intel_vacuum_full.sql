-- =============================================================================
-- OPTION A — VACUUM FULL of product_intel_matches
-- =============================================================================
--
-- ANALYSIS ONLY UNTIL YOU RUN IT. Nothing in this file has been executed.
--
-- WHAT THIS FIXES
--   product_intel_matches is 214 MB on disk but only ~74 MB of live data, with
--   ~149 MB (67%) free INSIDE the file and only 116-1,457 dead tuples. Space
--   that is free-but-not-dead is the signature of tuples being REWRITTEN rather
--   than deleted, which is exactly what the per-scan upsert does (Step 5a). A
--   plain VACUUM cannot return it; VACUUM FULL rewrites the file.
--
--   Expected result: ~214 MB -> ~80-85 MB table (74 MB live + fillfactor),
--   i.e. 259 MB -> ~125 MB for table+indexes. Saves ~135 MB.
--
--   This does NOT stop it growing back. Until the changed-only guard in Step 5a
--   is applied, the next full scan rewrites all 57,582 rows again.
--
-- ⚠ PEAK DISK — READ THIS FIRST
--   The database is 399 MB of a 500 MB limit: about 101 MB free. VACUUM FULL
--   writes a COMPLETE NEW COPY of the table (214 MB) before dropping the old
--   one. 214 MB will NOT fit in 101 MB and the command will fail part-way with
--   "could not extend file ... No space left on device".
--
--   So run this ONLY after something else has freed ~120 MB, or run script B
--   instead (it writes only the rows it keeps, so its peak is smaller).
--
-- LOCK BEHAVIOUR
--   ACCESS EXCLUSIVE for the entire rewrite. The table is unreadable and
--   unwritable for that time. On 57,582 rows this is seconds, not minutes, but
--   it blocks every Product Intel read while it runs.
--
-- WHEN TO RUN
--   In a quiet window, with the worker IDLE and stopped. Do NOT run during a
--   scan. The worker exits on its own after WORKER_IDLE_EXIT_SEC (60 s) of an
--   empty queue, so confirm the Machine is stopped before starting.
--
-- ROLLBACK
--   VACUUM FULL is not transactional and cannot be rolled back — but it also
--   changes no data, only its physical layout. If it fails half-way the table
--   is unchanged and valid (the failed rewrite is discarded). The real rollback
--   is the backup in step 0.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. BACKUP / EXPORT FIRST. Run these BEFORE anything else.
--
--    A logical export is the only rollback for a rewrite. 259 MB of table plus
--    47 MB of decisions; export to your machine, not into the database.
-- -----------------------------------------------------------------------------
-- From a shell with psql and DATABASE_URL set (the direct connection string,
-- NOT the pooled one):
--
--   pg_dump --data-only --table=public.product_intel_matches \
--           --file=product_intel_matches_$(date +%Y%m%d).sql "$DATABASE_URL"
--
--   pg_dump --data-only --table=public.product_intel_review_decisions \
--           --file=product_intel_review_decisions_$(date +%Y%m%d).sql "$DATABASE_URL"
--
-- Verify the exports are non-empty and contain INSERT statements:
--
--   wc -l product_intel_matches_*.sql
--   grep -c '^INSERT' product_intel_matches_*.sql
--
-- Do not continue until both files look right.

-- -----------------------------------------------------------------------------
-- 1. RECORD THE BEFORE STATE, so the result is measurable.
-- -----------------------------------------------------------------------------
SELECT
    pg_size_pretty(pg_total_relation_size('public.product_intel_matches')) AS total_before,
    pg_size_pretty(pg_relation_size('public.product_intel_matches'))       AS table_before,
    pg_size_pretty(pg_indexes_size('public.product_intel_matches'))        AS indexes_before;

SELECT count(*) AS rows_before FROM public.product_intel_matches;

-- If pgstattuple is available, this is the number that justifies the rewrite.
-- free_percent should be around 67.
SELECT * FROM pgstattuple_approx('public.product_intel_matches');

-- -----------------------------------------------------------------------------
-- 2. CHECK THE HEADROOM.
--
--    Within the database we can only measure the database itself; the 500 MB
--    PLAN limit is on the Supabase dashboard, not in pg. Check the dashboard's
--    "Database size" figure and confirm ~220 MB of headroom before step 3.
-- -----------------------------------------------------------------------------
SELECT current_database() AS database,
       pg_size_pretty(pg_database_size(current_database())) AS db_size;

-- DO NOT RUN STEP 3 UNLESS ~220 MB IS AVAILABLE AT THE PLAN LEVEL.

-- -----------------------------------------------------------------------------
-- 3. THE VACUUM FULL.
--
--    Run OUTSIDE a transaction block: VACUUM cannot run inside BEGIN/COMMIT.
--    ANALYZE afterwards refreshes the planner statistics, which the rewrite
--    invalidates.
-- -----------------------------------------------------------------------------
VACUUM (FULL, VERBOSE) public.product_intel_matches;

-- Same treatment for the audit table: it is 47 MB of live data with its own
-- bloat from per-scan inserts, though far less than the matches table.
VACUUM (FULL, VERBOSE) public.product_intel_review_decisions;

ANALYZE public.product_intel_matches;
ANALYZE public.product_intel_review_decisions;

-- -----------------------------------------------------------------------------
-- 4. VERIFY. The table should be markedly smaller and the row count unchanged.
-- -----------------------------------------------------------------------------
SELECT
    pg_size_pretty(pg_total_relation_size('public.product_intel_matches')) AS total_after,
    pg_size_pretty(pg_relation_size('public.product_intel_matches'))       AS table_after,
    pg_size_pretty(pg_indexes_size('public.product_intel_matches'))        AS indexes_after;

SELECT count(*) AS rows_after FROM public.product_intel_matches;
-- rows_after MUST equal rows_before. VACUUM FULL deletes nothing.

SELECT * FROM pgstattuple_approx('public.product_intel_matches');
-- free_percent should now be small (a few percent), not 67.

-- -----------------------------------------------------------------------------
-- 5. IF THE ROW COUNTS DIFFER
--    That would mean something other than VACUUM FULL ran. Restore the exports
--    from step 0 immediately and treat it as an incident. VACUUM FULL on its
--    own cannot change a row count.
-- -----------------------------------------------------------------------------
