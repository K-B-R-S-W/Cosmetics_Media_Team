-- 035 DOWN: remove the Product Intel change log.
-- Manual rollback only, after 037 and 036 have been rolled back.
DROP TABLE IF EXISTS public.product_intel_events;
