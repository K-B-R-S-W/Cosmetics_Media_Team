-- 065 down (manual only; never run automatically)
BEGIN;
DROP INDEX IF EXISTS public.idx_competitor_ads_last_returned_capture;
ALTER TABLE public.competitor_ads DROP COLUMN IF EXISTS last_returned_capture_id;
COMMIT;
