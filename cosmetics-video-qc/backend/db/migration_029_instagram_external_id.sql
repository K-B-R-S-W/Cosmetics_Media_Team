-- 029_instagram_external_id.sql
-- RUN 2 / W7: a stable external id so a re-fetched post maps onto the same row.
--
-- Instagram rows were keyed by a fresh uuid4, so the same post fetched by two runs
-- could not be recognised; dedup relied on exact URL equality, which fails for
-- /reel/ vs /reels/ and for a missing shortcode.
--
-- NON-DESTRUCTIVE:
--   * adds a nullable column; no existing column is changed or dropped;
--   * backfills only rows whose URL yields an identifier;
--   * creates the unique index ONLY when the backfill produced no duplicates,
--     otherwise it raises a NOTICE and skips the index, so live data is never
--     rejected. Re-run after the duplicates are resolved.
--
-- Idempotent and re-runnable.

ALTER TABLE public.competitor_posts
  ADD COLUMN IF NOT EXISTS external_id TEXT;

-- The shortcode is extracted once into a CTE so the UPDATE keeps a short, visible
-- WHERE (the runner's safety scan only looks 160 characters past SET).
WITH parsed AS (
  SELECT
    id,
    regexp_match(post_url, 'instagram\.com/(?:p|reel|reels|tv)/([A-Za-z0-9_-]+)', 'i') AS match
  FROM public.competitor_posts
  WHERE external_id IS NULL
    AND platform = 'instagram'
    AND post_url ~* 'instagram\.com/(p|reel|reels|tv)/[A-Za-z0-9_-]+'
)
UPDATE public.competitor_posts p SET external_id = 'instagram:' || parsed.match[1]
FROM parsed
WHERE p.id = parsed.id AND p.external_id IS NULL AND parsed.match IS NOT NULL;

DO $$
DECLARE
  duplicate_count integer;
  duplicate_sample text;
BEGIN
  SELECT count(*), string_agg(external_id, ', ')
  INTO duplicate_count, duplicate_sample
  FROM (
    SELECT external_id
    FROM public.competitor_posts
    WHERE external_id IS NOT NULL
    GROUP BY external_id
    HAVING count(*) > 1
  ) AS dup;

  IF duplicate_count > 0 THEN
    RAISE NOTICE
      '029: % external_id value(s) are duplicated; the unique index was NOT created. Resolve these rows, then re-run. Examples: %',
      duplicate_count, left(duplicate_sample, 400);
  ELSE
    RAISE NOTICE '029: no duplicate external_id values; creating uq_competitor_posts_external_id.';
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM (
      SELECT external_id FROM public.competitor_posts
      WHERE external_id IS NOT NULL GROUP BY external_id HAVING count(*) > 1
    ) AS dup
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_competitor_posts_external_id
      ON public.competitor_posts (external_id);
  ELSE
    RAISE NOTICE '029: unique index skipped because duplicates remain.';
  END IF;
END $$;

-- A plain lookup index so the dedup read is cheap even before the unique index.
CREATE INDEX IF NOT EXISTS competitor_posts_external_id_idx
  ON public.competitor_posts (external_id);
