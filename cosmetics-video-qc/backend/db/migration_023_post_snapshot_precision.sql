-- ==============================================================================
-- Migration 023: metric precision, the actor that produced a snapshot, and a small raw
-- dict, so growth is never compared across a change of source or across rounded numbers.
--
-- WHY. Phase 13 wrote snapshots from the ingest path with no way to tell "9300" (a compact
-- "9.3K" from the old Facebook scraper) from "9300" measured exactly, or to tell which
-- actor produced a number. The watchlist refresh now re-reads known posts with a dedicated
-- actor per platform, so a snapshot also records that actor and whether the platform gave
-- an exact or a displayed/rounded value.
--
-- Additive and idempotent. Apply with:
--     supabase db execute --file backend/db/migration_023_post_snapshot_precision.sql
-- ==============================================================================

BEGIN;

-- Per-metric precision: {"views": "exact", "shares": "exact_or_displayed", ...}
-- where a value is one of exact / compact_rounded / exact_or_displayed.
ALTER TABLE public.post_metric_snapshots
    ADD COLUMN IF NOT EXISTS precision JSONB;

-- The Apify actor id that produced this row (the watchlist refresh actors, or the scan).
ALTER TABLE public.post_metric_snapshots
    ADD COLUMN IF NOT EXISTS source_actor TEXT;

-- A SMALL dict of extra fields only (never the whole actor row).
ALTER TABLE public.post_metric_snapshots
    ADD COLUMN IF NOT EXISTS raw JSONB;

CREATE INDEX IF NOT EXISTS idx_post_metric_snapshots_actor
    ON public.post_metric_snapshots(post_id, source_actor, captured_at DESC);

COMMIT;
