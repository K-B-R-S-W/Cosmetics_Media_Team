-- 029_instagram_external_id_down.sql
-- Reverses migration_029_instagram_external_id.sql.
-- Dropping external_id loses only the derived identifier; posts are untouched.

DROP INDEX IF EXISTS public.uq_competitor_posts_external_id;
DROP INDEX IF EXISTS public.competitor_posts_external_id_idx;

ALTER TABLE IF EXISTS public.competitor_posts
  DROP COLUMN IF EXISTS external_id;
