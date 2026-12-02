-- 054_trend_run_progress.sql
-- Trends: real progress for a running scan.
--
-- WHY
--   The scan banner was one sentence because nothing recorded what the actor run
--   was doing. It is now a real phase plus a real item count, written by the
--   worker while the run is alive.
--
-- WHAT IS STORED
--   progress_phase      the phase the worker last reported
--                       ('starting' | 'collecting' | 'scoring' | 'saving' | 'done')
--   progress_items      the actor's REAL dataset item count at that moment
--   progress_expected   plan.results_cap, the "up to N" the bar is measured against
--   progress_updated_at when the last write happened
--
-- STRICTLY ADDITIVE and IDEMPOTENT, so `python -m db.migrate --apply` accepts it:
--   * three nullable columns with no default and no backfill (an existing row
--     reads as "no progress known", which the page renders as indeterminate)
--   * no constraint, no index, no UPDATE, no DELETE, no DROP
--   * only public.trend_runs is named
--
-- The worker tolerates this migration NOT being applied: its progress writer
-- detects the missing column once, disables itself for that run, and the scan
-- still completes (see trends/progress.py). The frontend does the same on read.

ALTER TABLE public.trend_runs
    ADD COLUMN IF NOT EXISTS progress_phase TEXT;

ALTER TABLE public.trend_runs
    ADD COLUMN IF NOT EXISTS progress_items INTEGER;

ALTER TABLE public.trend_runs
    ADD COLUMN IF NOT EXISTS progress_expected INTEGER;

ALTER TABLE public.trend_runs
    ADD COLUMN IF NOT EXISTS progress_updated_at TIMESTAMPTZ;

COMMENT ON COLUMN public.trend_runs.progress_phase IS
    'Last phase the Trends worker reported: starting, collecting, scoring, saving, done.';

COMMENT ON COLUMN public.trend_runs.progress_items IS
    'Real item count read from the Apify dataset while the run was collecting.';

COMMENT ON COLUMN public.trend_runs.progress_expected IS
    'The scan plan''s results cap ("up to N"), used as the collecting denominator.';

COMMENT ON COLUMN public.trend_runs.progress_updated_at IS
    'When the phase was last written. Diagnostic only: never used to decide a scan is dead.';
