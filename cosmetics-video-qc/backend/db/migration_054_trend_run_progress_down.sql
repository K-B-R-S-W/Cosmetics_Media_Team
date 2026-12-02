-- 054_trend_run_progress_down.sql
-- Revert 054: drop the four Trends progress columns.
--
-- NEVER run this through `python -m db.migrate` (the repo's single write path
-- forbids *_down.sql execution); it exists so the owner has a written rollback.
--
-- Dropping these columns forgets how far a live scan had got. Nothing else
-- references them: the worker and the API both read them best-effort and fall
-- back to an indeterminate bar, so a revert is safe but loses the progress UI.
-- No row is deleted or altered by the DROP itself.

BEGIN;

ALTER TABLE public.trend_runs
    DROP COLUMN IF EXISTS progress_phase;

ALTER TABLE public.trend_runs
    DROP COLUMN IF EXISTS progress_items;

ALTER TABLE public.trend_runs
    DROP COLUMN IF EXISTS progress_expected;

ALTER TABLE public.trend_runs
    DROP COLUMN IF EXISTS progress_updated_at;

COMMIT;
