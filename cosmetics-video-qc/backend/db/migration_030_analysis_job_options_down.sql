-- 030_analysis_job_options_down.sql
-- Reverses migration_030_analysis_job_options.sql.
-- Dropping the column loses only the recorded per-job check selection.

ALTER TABLE IF EXISTS public.analysis_jobs
  DROP COLUMN IF EXISTS options;
