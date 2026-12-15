-- Rollback for migration 072. Never run by the migration runner.
-- Dropping the columns loses only the new switches; no competitor data is touched.
BEGIN;
DROP FUNCTION IF EXISTS public.purge_competitor_data(TEXT, TEXT[]);
ALTER TABLE public.product_intel_stores DROP COLUMN IF EXISTS counts_in_analysis;
ALTER TABLE public.product_intel_stores DROP COLUMN IF EXISTS custom_product_prefix;
ALTER TABLE public.competitors DROP COLUMN IF EXISTS show_product_intel;
ALTER TABLE public.competitors DROP COLUMN IF EXISTS show_ads;
ALTER TABLE public.competitors DROP COLUMN IF EXISTS show_social;
ALTER TABLE public.competitors DROP COLUMN IF EXISTS is_direct;
COMMIT;
