-- 051_product_intel_host_cooldowns_down.sql
-- Revert 051: drop the Product Intel per-host 429 cooldown table and function.
--
-- NEVER run this through `python -m db.migrate` (the repo's single write path
-- forbids *_down.sql execution); it exists so the owner has a written rollback.
--
-- Dropping the table DELETES every live cooldown, which is the opposite of what
-- the feature is for: after this runs, the next Product Intel scan may request a
-- host that told us to wait. Only run it if the feature itself is being removed.
-- Nothing else references these objects.

BEGIN;

DROP FUNCTION IF EXISTS public.set_product_intel_host_cooldown(TEXT, TIMESTAMPTZ, TEXT);

DROP TABLE IF EXISTS public.product_intel_host_cooldowns;

COMMIT;
