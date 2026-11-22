-- 027_queue_wake_error_down.sql
-- Reverses migration_027_queue_wake_error.sql.
-- Dropping these columns loses only the recorded wake-failure text.

ALTER TABLE IF EXISTS public.scraper_runs
  DROP COLUMN IF EXISTS wake_error;

ALTER TABLE IF EXISTS public.analysis_jobs
  DROP COLUMN IF EXISTS wake_error;
