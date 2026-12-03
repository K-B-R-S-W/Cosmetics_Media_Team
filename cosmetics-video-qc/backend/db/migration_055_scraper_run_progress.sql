-- 055_scraper_run_progress.sql
-- Competitor Intelligence: real per-profile progress for running scraper_runs.
--
-- Strictly additive and idempotent: five nullable columns with no default,
-- no constraint, no index, and no backfill. Trends and other run types in
-- scraper_runs do not read or write these columns and remain untouched.

ALTER TABLE public.scraper_runs
    ADD COLUMN IF NOT EXISTS progress_phase TEXT;

ALTER TABLE public.scraper_runs
    ADD COLUMN IF NOT EXISTS progress_done INTEGER;

ALTER TABLE public.scraper_runs
    ADD COLUMN IF NOT EXISTS progress_total INTEGER;

ALTER TABLE public.scraper_runs
    ADD COLUMN IF NOT EXISTS progress_label TEXT;

ALTER TABLE public.scraper_runs
    ADD COLUMN IF NOT EXISTS progress_updated_at TIMESTAMPTZ;

COMMENT ON COLUMN public.scraper_runs.progress_phase IS
    'Last phase the Competitor Intel worker reported: starting, scanning, saving, done.';

COMMENT ON COLUMN public.scraper_runs.progress_done IS
    'Number of competitor profiles finished so far in this run.';

COMMENT ON COLUMN public.scraper_runs.progress_total IS
    'Total number of active competitor profiles planned for this run.';

COMMENT ON COLUMN public.scraper_runs.progress_label IS
    'Display label for the current profile being scanned ("{Brand} · {Platform}").';

COMMENT ON COLUMN public.scraper_runs.progress_updated_at IS
    'When progress_* was last written. Diagnostic only.';
