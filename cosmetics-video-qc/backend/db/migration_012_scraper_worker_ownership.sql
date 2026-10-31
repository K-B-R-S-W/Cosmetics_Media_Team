BEGIN;
ALTER TABLE public.scraper_runs ADD COLUMN IF NOT EXISTS worker_id TEXT;
CREATE INDEX IF NOT EXISTS idx_scraper_runs_reaper ON public.scraper_runs(status, started_at, worker_id);
COMMIT;
