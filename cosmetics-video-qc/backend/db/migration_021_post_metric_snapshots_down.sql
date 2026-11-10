-- ==============================================================================
-- Migration 021 DOWN: remove the post metric history added by 021.
--
-- Drops only what 021 created. The baseline snapshots and watchlist rows go with the
-- tables; `competitors.is_own` is dropped, which loses only that flag (the counters in
-- `competitor_posts` keep their newest values, because they were always live columns).
-- ==============================================================================

BEGIN;

DROP INDEX IF EXISTS public.idx_post_metric_snapshots_post_run;
DROP INDEX IF EXISTS public.idx_post_metric_snapshots_post_time;
DROP TABLE IF EXISTS public.post_metric_snapshots;
DROP TABLE IF EXISTS public.post_watchlist;

ALTER TABLE public.competitors DROP COLUMN IF EXISTS is_own;
ALTER TABLE public.competitor_check_runs DROP CONSTRAINT IF EXISTS competitor_check_runs_kind_check;
ALTER TABLE public.competitor_check_runs DROP COLUMN IF EXISTS kind;

COMMIT;
