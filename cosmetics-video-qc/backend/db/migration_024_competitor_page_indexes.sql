-- 024_competitor_page_indexes.sql
-- Read-path indexes for the Competitor Intelligence feed and ads list.
-- Apply manually. The API now orders/pages in Postgres instead of reading every
-- row; these indexes support those ORDER BY ... LIMIT patterns.
-- Plain CREATE INDEX (not CONCURRENTLY) so it can run in the SQL editor's
-- transaction; the tables are small enough for the brief write lock.

CREATE INDEX IF NOT EXISTS competitor_posts_posted_at_id_idx
  ON public.competitor_posts (posted_at DESC NULLS LAST, id);

CREATE INDEX IF NOT EXISTS competitor_posts_post_date_id_idx
  ON public.competitor_posts (post_date DESC NULLS LAST, id);

CREATE INDEX IF NOT EXISTS competitor_posts_likes_id_idx
  ON public.competitor_posts (likes DESC NULLS LAST, id);

CREATE INDEX IF NOT EXISTS competitor_posts_views_id_idx
  ON public.competitor_posts (views DESC NULLS LAST, id);

CREATE INDEX IF NOT EXISTS competitor_posts_platform_posted_at_id_idx
  ON public.competitor_posts (platform, posted_at DESC NULLS LAST, id);

CREATE INDEX IF NOT EXISTS competitor_posts_platform_post_date_id_idx
  ON public.competitor_posts (platform, post_date DESC NULLS LAST, id);

CREATE INDEX IF NOT EXISTS competitor_ads_last_seen_captured_idx
  ON public.competitor_ads (last_seen_at DESC NULLS LAST, captured_at DESC NULLS LAST);

CREATE INDEX IF NOT EXISTS competitor_ads_group_capture_idx
  ON public.competitor_ads (competitor_name, platform, source, last_seen_at DESC NULLS LAST, captured_at DESC NULLS LAST);

CREATE INDEX IF NOT EXISTS competitor_ad_snapshots_ad_captured_idx
  ON public.competitor_ad_snapshots (ad_id, captured_at DESC);
