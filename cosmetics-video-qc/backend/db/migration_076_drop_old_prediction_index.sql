-- migration 076: remove the old one-forecast-per-video index where it came back.
--
-- Migration 061 replaced uq_prediction_runs_automated_job_id (one row per job) with
-- uq_prediction_runs_automated_job_platform (one row per job AND platform). On a database
-- created from supabase_schema.sql, 061 is recorded as already done and 059 then runs
-- after it, which brings the old index back. Only the first platform's forecast can be
-- saved while it exists.
-- This file creates nothing on purpose: "migrate --backfill" records a migration as done when
-- everything it creates already exists, which would skip the removal on a new database.
-- No row is changed. Does nothing where the old index is already gone. Safe to re-run.

BEGIN;

DROP INDEX IF EXISTS public.uq_prediction_runs_automated_job_id;

COMMIT;
