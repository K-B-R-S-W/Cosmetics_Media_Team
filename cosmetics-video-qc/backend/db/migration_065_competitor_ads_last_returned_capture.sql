-- 065_competitor_ads_last_returned_capture.sql
-- Additive and idempotent. Records which capture last RETURNED an ad (not only the
-- newest N that get a snapshot), so the page can tell "still running but cut by N"
-- from "no longer returned by the actor" (ended). NULL = captured before this column
-- existed; the page falls back to the snapshot rule for those rows.
BEGIN;
ALTER TABLE public.competitor_ads ADD COLUMN IF NOT EXISTS last_returned_capture_id UUID;
CREATE INDEX IF NOT EXISTS idx_competitor_ads_last_returned_capture
    ON public.competitor_ads(last_returned_capture_id)
    WHERE last_returned_capture_id IS NOT NULL;
COMMIT;
