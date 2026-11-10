-- ==============================================================================
-- Migration 021: post metric history (likes/views growth over time).
--
-- THE PROBLEM. `_merge_existing_post` only fills EMPTY columns, so the counters of an
-- existing post are frozen at its first capture. A post that went from 100 to 1,000,000
-- likes still shows 100, and nobody can show the growth.
--
-- THE FIX. Every capture now also writes ONE row per post holding exactly what that run
-- reported (NULL when the platform did not report it, never 0), while
-- `competitor_posts` keeps the newest reported value for the feed.
--
-- Additive and idempotent: no existing column changes meaning, no existing row is
-- rewritten, and running it twice is safe. Apply with:
--     supabase db execute --file backend/db/migration_021_post_metric_snapshots.sql
-- (or paste the file into the Supabase SQL editor). Nothing here touches old data.
-- ==============================================================================

BEGIN;

-- ---------------------------------------------------------------- snapshots ---

CREATE TABLE IF NOT EXISTS public.post_metric_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    post_id TEXT NOT NULL REFERENCES public.competitor_posts(id) ON DELETE CASCADE,
    platform TEXT,
    competitor_name TEXT,
    captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Where the numbers came from: a scheduled/manual scan, a watchlist refresh, or the
    -- one-off baseline backfill.
    source TEXT NOT NULL DEFAULT 'scan' CHECK (source IN ('scan', 'manual_refresh', 'baseline')),
    -- Public counts only. NULL means "the platform did not report it", never 0.
    views BIGINT,
    likes BIGINT,
    comments BIGINT,
    shares BIGINT,
    saves BIGINT,
    followers_at_capture INT,
    scraper_run_id UUID
);

-- One snapshot per post per run, so a retried run cannot double-count a capture.
CREATE UNIQUE INDEX IF NOT EXISTS idx_post_metric_snapshots_post_run
    ON public.post_metric_snapshots(post_id, scraper_run_id)
    WHERE scraper_run_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_post_metric_snapshots_post_time
    ON public.post_metric_snapshots(post_id, captured_at DESC);

-- ----------------------------------------------------------------- watchlist ---

-- The posts the manual refresh re-reads: the latest 3 per competitor per platform plus
-- the pinned ones. Nothing runs on a timer; a button (or a scan) does the work.
CREATE TABLE IF NOT EXISTS public.post_watchlist (
    post_id TEXT PRIMARY KEY REFERENCES public.competitor_posts(id) ON DELETE CASCADE,
    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    preferred BOOLEAN NOT NULL DEFAULT false
);

-- ------------------------------------------------------------- refresh runs ---

-- The post refresh reuses the existing check-run queue (queued -> claimed -> status), so
-- the page can poll it exactly like Check progress. `kind` keeps it from being mistaken
-- for a brand check in history.
ALTER TABLE public.competitor_check_runs
    ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'brand_check';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'competitor_check_runs_kind_check'
    ) THEN
        ALTER TABLE public.competitor_check_runs
            ADD CONSTRAINT competitor_check_runs_kind_check
            CHECK (kind IN ('brand_check', 'post_refresh'));
    END IF;
END;
$$;

-- ------------------------------------------------------------- own pages ------

-- The Cosmetics.lk pages are public too, so they go through the same pipeline as the
-- competitors instead of the login-based own_accounts/own_posts tables: no credentials,
-- no scraping an authenticated view. `is_own` is how the dashboard tells them apart.
ALTER TABLE public.competitors ADD COLUMN IF NOT EXISTS is_own BOOLEAN NOT NULL DEFAULT false;

-- ----------------------------------------------------------------- access -----

ALTER TABLE public.post_metric_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.post_watchlist ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.post_metric_snapshots FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.post_watchlist FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.post_metric_snapshots TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.post_watchlist TO service_role;

COMMIT;
