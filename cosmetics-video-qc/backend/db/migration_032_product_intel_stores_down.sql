-- 032 DOWN: remove the Product Intel store registry.
-- Manual rollback only, after 037 through 033 have been rolled back.
DROP TABLE IF EXISTS public.product_intel_stores;
