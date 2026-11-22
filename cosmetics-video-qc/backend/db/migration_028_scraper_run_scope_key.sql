-- 028_scraper_run_scope_key.sql
-- RUN 2 / W5: one active scraper run per unit of work.
--
-- Before this, "scan all competitors" and "scan one competitor" were both just
-- queued rows of the same run_type, so two enqueue paths could duplicate work and
-- nothing could refuse the second. The scope key is written by the enqueue paths
-- (competitors/run_scope.py) as <run_type>:<platform>:<target>[:<days>].
--
-- SAFETY: the partial unique index is created ONLY when the existing rows contain
-- no duplicate active scope. If duplicates exist the migration prints a notice and
-- creates no index, so it never fails on live data. Re-run it after the duplicates
-- are resolved (or after the backfill assigns distinct keys).
--
-- Idempotent and re-runnable. No row is deleted or rewritten.

-- 1. Add the column (nullable: old rows have no scope until backfilled).
ALTER TABLE public.scraper_runs
  ADD COLUMN IF NOT EXISTS scope_key TEXT;

-- 2. Backfill only rows that have no key yet, from the columns that define scope.
--    The platform is 'all' for a full scan; a manual single-target run sets its own.
--    `details->>'scope_key'` wins when an enqueue path already wrote the exact key.
--    The WHERE is kept on the same line as the UPDATE so the safety scan can see it.
UPDATE public.scraper_runs SET scope_key = coalesce(
      nullif(details->>'scope_key', ''),
      lower(run_type) || ':' || coalesce(nullif(lower(platform), ''), 'all') || ':all'
    ) WHERE scope_key IS NULL;

-- 3. Report duplicates instead of failing.
DO $$
DECLARE
  duplicate_count integer;
  sample text;
BEGIN
  SELECT count(*), string_agg(scope_key, ', ')
  INTO duplicate_count, sample
  FROM (
    SELECT scope_key
    FROM public.scraper_runs
    WHERE status IN ('queued', 'running')
    GROUP BY scope_key
    HAVING count(*) > 1
  ) AS dup;

  IF duplicate_count > 0 THEN
    RAISE NOTICE
      '028: % scope key(s) have more than one active row (%). No unique index was created. Resolve these rows, then re-run this migration. Examples: %',
      duplicate_count, duplicate_count, left(sample, 400);
    RETURN;
  END IF;

  RAISE NOTICE '028: no duplicate active scope keys; creating uq_scraper_runs_active_scope.';
END $$;

-- 4. The partial unique index, created only when the check above found nothing.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM (
      SELECT scope_key
      FROM public.scraper_runs
      WHERE status IN ('queued', 'running')
      GROUP BY scope_key
      HAVING count(*) > 1
    ) AS dup
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_scraper_runs_active_scope
      ON public.scraper_runs (scope_key)
      WHERE status IN ('queued', 'running');
  ELSE
    RAISE NOTICE '028: unique index skipped because duplicates remain.';
  END IF;
END $$;

-- 5. An index for the scope lookup the enqueue paths do before inserting.
CREATE INDEX IF NOT EXISTS scraper_runs_scope_active_idx
  ON public.scraper_runs (scope_key, status);
