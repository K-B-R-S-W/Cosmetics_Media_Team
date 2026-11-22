-- 027_queue_wake_error.sql
-- RUN 2 / W3: record why an on-demand worker start failed.
--
-- The wake is now fired after the response (after() in the analyze route) and no
-- longer gated on a fresh worker heartbeat. When the Fly start fails, the queued
-- row keeps the reason so the UI can say "start the worker manually" instead of
-- showing a job that never moves.
--
-- Nullable with no default: every existing row stays NULL, which means "no wake
-- failure recorded" and keeps the current behaviour for history.
-- Safe to re-run.

ALTER TABLE public.analysis_jobs
  ADD COLUMN IF NOT EXISTS wake_error TEXT;

ALTER TABLE public.scraper_runs
  ADD COLUMN IF NOT EXISTS wake_error TEXT;
