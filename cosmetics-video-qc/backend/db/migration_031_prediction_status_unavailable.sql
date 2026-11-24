-- ==============================================================================
-- Migration 031 (RUN 15 / F2-01): allow prediction_status = 'UNAVAILABLE'.
--
-- THE PROBLEM. RUN 11's F-08 fix made the worker record a failed prediction stage
-- honestly: `worker/orchestrator.py` now sets `prediction_status = "UNAVAILABLE"`
-- instead of claiming "UNLOCKED" with no forecast behind it. The `reports` column
-- was never widened, so its CHECK still allowed only UNLOCKED and LOCKED_MUST_FIX.
-- Postgres therefore rejected the INSERT. `worker/runner.py` retries a failed write
-- three times and then raises, so the whole job failed and a COMPLETED analysis was
-- thrown away — the report was lost, not just the prediction.
--
-- THE FIX. Widen the CHECK to the three values the worker can actually write. The
-- constraint was declared inline in `supabase_schema.sql`, so Postgres named it
-- `reports_prediction_status_check` (the same convention migration_004 and
-- migration_019 rely on for `prediction_runs_run_type_check` and
-- `competitor_ads_source_check`).
--
-- Additive and idempotent: `DROP CONSTRAINT IF EXISTS` then `ADD CONSTRAINT` is safe
-- to run twice; the second run just recreates the same constraint. No row is
-- rewritten and no other column changes meaning. Apply with:
--     supabase db execute --file backend/db/migration_031_prediction_status_unavailable.sql
-- (or paste the file into the Supabase SQL editor).
--
-- PRECONDITION FOR THE OWNER: check the live constraint definition before applying
-- (`select pg_get_constraintdef(oid) from pg_constraint
--   where conrelid = 'public.reports'::regclass and conname like '%prediction_status%';`).
-- If the deployed database named it differently, rename the DROP above to match.
-- ==============================================================================

BEGIN;

ALTER TABLE public.reports
    DROP CONSTRAINT IF EXISTS reports_prediction_status_check;

ALTER TABLE public.reports
    ADD CONSTRAINT reports_prediction_status_check
    CHECK (prediction_status IN ('UNLOCKED', 'LOCKED_MUST_FIX', 'UNAVAILABLE'));

COMMIT;
