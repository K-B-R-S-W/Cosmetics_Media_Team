-- 034 DOWN: remove the Product Intel current-state catalogue.
-- Manual rollback only, after 037 through 035 have been rolled back.
DROP TABLE IF EXISTS public.product_intel_thumbnails;
DROP TABLE IF EXISTS public.product_intel_offers;
DROP TABLE IF EXISTS public.product_intel_own_variants;
DROP TABLE IF EXISTS public.product_intel_own_products;
