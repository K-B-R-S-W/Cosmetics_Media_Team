-- 030_analysis_job_options.sql
-- RUN 2 / W8: per-job optional QC selection.
--
-- The Analyzer submit flow needs to record which optional checks this job asked
-- for, so the worker can enable them for this job only and the report can snapshot
-- the state it ran with. No checks become enabled globally.
--
-- Additive and nullable: every existing row keeps NULL, which means "no per-job
-- selection" and preserves the current behaviour exactly.
-- Safe to re-run.

ALTER TABLE public.analysis_jobs
  ADD COLUMN IF NOT EXISTS options JSONB;

COMMENT ON COLUMN public.analysis_jobs.options IS
  'Per-job options (RUN 2 / W8). optional_checks: allow-listed check ids this job selected. NULL means none.';
