-- Roll back 062. Run by hand only, after reverting the code that uses it.
--
-- scan_id cannot become NOT NULL again while events written by a check exist,
-- so this removes exactly those rows (they have no scan_id). Export them first
-- if the price history matters.

DELETE FROM public.product_intel_events WHERE scan_id IS NULL;

DROP INDEX IF EXISTS public.uq_product_intel_events_check_once;

ALTER TABLE public.product_intel_events DROP COLUMN IF EXISTS check_id;

ALTER TABLE public.product_intel_events ALTER COLUMN scan_id SET NOT NULL;

DROP FUNCTION IF EXISTS public.claim_next_product_intel_check(TEXT);

DROP TABLE IF EXISTS public.product_intel_checks;
