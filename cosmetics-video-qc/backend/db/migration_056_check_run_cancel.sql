-- 056_check_run_cancel.sql
-- Competitor Intelligence: cooperative stop/cancel for Ad Intelligence check runs.
--
-- Additive and idempotent:
--   1. Allows 'cancelled' in competitor_check_runs.status CHECK constraint.
--   2. Adds cancel_requested BOOLEAN NOT NULL DEFAULT FALSE.

ALTER TABLE public.competitor_check_runs
    DROP CONSTRAINT IF EXISTS competitor_check_runs_status_check;

ALTER TABLE public.competitor_check_runs
    ADD CONSTRAINT competitor_check_runs_status_check
    CHECK (status IN ('queued', 'running', 'completed', 'failed', 'refused', 'cancelled'));

ALTER TABLE public.competitor_check_runs
    ADD COLUMN IF NOT EXISTS cancel_requested BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN public.competitor_check_runs.cancel_requested IS
    'Set to TRUE by POST /api/competitors/check/[runId]/stop so the worker stops cooperatively.';
