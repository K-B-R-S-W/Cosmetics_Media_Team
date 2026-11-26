-- 041 DOWN: remove the Product Intel version indexes.
DROP INDEX IF EXISTS public.product_intel_matches_updated_idx;
DROP INDEX IF EXISTS public.product_intel_store_scans_finished_idx;
DROP INDEX IF EXISTS public.product_intel_review_decisions_created_idx;
