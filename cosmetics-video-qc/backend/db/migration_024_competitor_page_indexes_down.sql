-- 024_competitor_page_indexes_down.sql
-- Reverses migration_024_competitor_page_indexes.sql.

DROP INDEX IF EXISTS public.competitor_ad_snapshots_ad_captured_idx;
DROP INDEX IF EXISTS public.competitor_ads_group_capture_idx;
DROP INDEX IF EXISTS public.competitor_ads_last_seen_captured_idx;
DROP INDEX IF EXISTS public.competitor_posts_platform_post_date_id_idx;
DROP INDEX IF EXISTS public.competitor_posts_platform_posted_at_id_idx;
DROP INDEX IF EXISTS public.competitor_posts_views_id_idx;
DROP INDEX IF EXISTS public.competitor_posts_likes_id_idx;
DROP INDEX IF EXISTS public.competitor_posts_post_date_id_idx;
DROP INDEX IF EXISTS public.competitor_posts_posted_at_id_idx;
