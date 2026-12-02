-- 053_product_intel_brightdata_budget_down.sql
-- Revert 053: drop the Bright Data credit budget and its audit table.
--
-- NEVER run this through `python -m db.migrate` (the repo's single write path
-- forbids *_down.sql execution); it exists so the owner has a written rollback.
--
-- Dropping these objects forgets how many credits this month has used, so the
-- next scan of an enabled store would start the month's budget again. Only the
-- owner should make that call. Nothing else references these objects.

BEGIN;

DROP FUNCTION IF EXISTS public.record_product_intel_brightdata_failure(TEXT);
DROP FUNCTION IF EXISTS public.reserve_product_intel_brightdata_credit(TEXT, INTEGER);
DROP TABLE IF EXISTS public.product_intel_brightdata_requests;
DROP TABLE IF EXISTS public.product_intel_brightdata_usage;

COMMIT;
