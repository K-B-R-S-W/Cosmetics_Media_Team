-- ==============================================================================
-- Migration 023 DOWN: remove the precision/source_actor/raw columns.
--
-- The snapshot ROWS stay (the counts are still valid readings); only the new metadata is
-- removed, so a later re-run of 023 starts clean.
-- ==============================================================================

BEGIN;

DROP INDEX IF EXISTS public.idx_post_metric_snapshots_actor;

ALTER TABLE public.post_metric_snapshots DROP COLUMN IF EXISTS raw;
ALTER TABLE public.post_metric_snapshots DROP COLUMN IF EXISTS source_actor;
ALTER TABLE public.post_metric_snapshots DROP COLUMN IF EXISTS precision;

COMMIT;
