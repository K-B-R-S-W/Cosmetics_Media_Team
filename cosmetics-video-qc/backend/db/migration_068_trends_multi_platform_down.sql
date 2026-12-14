-- 068_trends_multi_platform_down.sql
-- Written rollback for 068. NEVER run through `python -m db.migrate` (it refuses
-- *_down.sql). Dropping forgets platform/category/region, relevance, trend score,
-- the categories and every view snapshot. No trend_items row is deleted.

BEGIN;

DROP TABLE IF EXISTS public.trend_item_snapshots;
DROP TABLE IF EXISTS public.trend_categories;

ALTER TABLE public.trend_items DROP COLUMN IF EXISTS velocity_views;
ALTER TABLE public.trend_items DROP COLUMN IF EXISTS trend_score;
ALTER TABLE public.trend_items DROP COLUMN IF EXISTS relevance_hits;
ALTER TABLE public.trend_items DROP COLUMN IF EXISTS relevance_score;
ALTER TABLE public.trend_items DROP COLUMN IF EXISTS region_tag;
ALTER TABLE public.trend_items DROP COLUMN IF EXISTS category;
ALTER TABLE public.trend_items DROP COLUMN IF EXISTS platform;

ALTER TABLE public.trend_seeds DROP COLUMN IF EXISTS region;
ALTER TABLE public.trend_seeds DROP COLUMN IF EXISTS category;
ALTER TABLE public.trend_seeds DROP COLUMN IF EXISTS platform;

COMMIT;
