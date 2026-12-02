-- 052_product_intel_feed_checkpoints_down.sql
-- Revert 052: drop the Product Intel feed resume cursor.
--
-- NEVER run this through `python -m db.migrate` (the repo's single write path
-- forbids *_down.sql execution); it exists so the owner has a written rollback.
--
-- Dropping this table discards every in-flight resume cursor. Nothing breaks:
-- the next scan of each store simply starts at page 1 again, which is the
-- behaviour before this migration. Nothing else references these objects.

BEGIN;

DROP TABLE IF EXISTS public.product_intel_feed_checkpoints;

COMMIT;
