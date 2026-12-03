-- 056_check_run_cancel_down.sql
-- Revert 056: drop cancel_requested and restore the 5-state status CHECK.
-- Never run this through `python -m db.migrate`; written rollback for the owner.

BEGIN;

ALTER TABLE public.competitor_check_runs
    DROP COLUMN IF EXISTS cancel_requested;

UPDATE public.competitor_check_runs
    SET status = 'failed',
        error_message = COALESCE(error_message, 'Stopped by the user')
    WHERE status = 'cancelled';

ALTER TABLE public.competitor_check_runs
    DROP CONSTRAINT IF EXISTS competitor_check_runs_status_check;

ALTER TABLE public.competitor_check_runs
    ADD CONSTRAINT competitor_check_runs_status_check
    CHECK (status IN ('queued', 'running', 'completed', 'failed', 'refused'));

COMMIT;
