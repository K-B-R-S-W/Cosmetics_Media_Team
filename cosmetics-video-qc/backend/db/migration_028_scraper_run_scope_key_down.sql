-- 028_scraper_run_scope_key_down.sql
-- Reverses migration_028_scraper_run_scope_key.sql.
-- Dropping scope_key loses only the derived key; run rows are untouched.

DROP INDEX IF EXISTS public.uq_scraper_runs_active_scope;
DROP INDEX IF EXISTS public.scraper_runs_scope_active_idx;

ALTER TABLE IF EXISTS public.scraper_runs
  DROP COLUMN IF EXISTS scope_key;
