-- 049_product_intel_snapshot_kind_down.sql
-- Revert 049: restore the migration 040 kind CHECK exactly as 040 declared it.
--
-- NEVER run this through `python -m db.migrate` (the repo's single write path
-- forbids *_down.sql execution); it exists so the owner has a written rollback.
--
-- ORDER MATTERS: narrowing the CHECK to two kinds REJECTS any existing
-- 'dashboard_section' row. Delete that row FIRST in the same transaction, or the
-- ADD CONSTRAINT will fail. Deleting a snapshot row is safe: a snapshot is a
-- cache, and a missing one is recomputed on the next request. It is still a row
-- deletion, so it needs the owner's explicit approval before it is run.

BEGIN;

DELETE FROM public.product_intel_snapshots
 WHERE kind = 'dashboard_section';

ALTER TABLE public.product_intel_snapshots
    DROP CONSTRAINT IF EXISTS product_intel_snapshots_kind_check;

ALTER TABLE public.product_intel_snapshots
    ADD CONSTRAINT product_intel_snapshots_kind_check
    CHECK (kind IN ('overview', 'brand_presence'));

COMMIT;
