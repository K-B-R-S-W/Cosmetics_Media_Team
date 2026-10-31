BEGIN;
ALTER TABLE public.competitor_ads ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
UPDATE public.competitor_ads SET last_seen_at = captured_at WHERE last_seen_at IS NULL;
ALTER TABLE public.competitor_ads ALTER COLUMN last_seen_at SET DEFAULT now();
ALTER TABLE public.competitor_ads ALTER COLUMN last_seen_at SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_competitor_ads_last_seen ON public.competitor_ads(last_seen_at DESC);
COMMIT;
