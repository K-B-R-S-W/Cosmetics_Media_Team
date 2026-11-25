-- 033 DOWN: remove the Product Intel scan tables and the separate claim RPC.
-- Manual rollback only, after 037 through 034 have been rolled back.
DROP FUNCTION IF EXISTS public.claim_next_product_intel_job(TEXT);
DROP TABLE IF EXISTS public.product_intel_scan_jobs;
DROP TABLE IF EXISTS public.product_intel_store_scans;
DROP TABLE IF EXISTS public.product_intel_scans;
