-- 055_scraper_run_progress_down.sql
-- Revert 055: drop the five Competitor Intel progress columns on scraper_runs.
-- Never run this through `python -m db.migrate`; written rollback for the owner.

BEGIN;

ALTER TABLE public.scraper_runs
    DROP COLUMN IF EXISTS progress_phase;

ALTER TABLE public.scraper_runs
    DROP COLUMN IF EXISTS progress_done;

ALTER TABLE public.scraper_runs
    DROP COLUMN IF EXISTS progress_total;

ALTER TABLE public.scraper_runs
    DROP COLUMN IF EXISTS progress_label;

ALTER TABLE public.scraper_runs
    DROP COLUMN IF EXISTS progress_updated_at;

COMMIT;
