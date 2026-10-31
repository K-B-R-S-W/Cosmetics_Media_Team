BEGIN TRANSACTION READ ONLY;

-- Safe release evidence only. This script intentionally returns no ad content,
-- setting values, credentials, URLs, or provider configuration.

-- Dashboard-applied migrations do not necessarily create the Supabase CLI
-- migration ledger. Report its availability without referencing a relation
-- that may not exist; object-level checks below are authoritative here.
SELECT to_regclass('supabase_migrations.schema_migrations') IS NOT NULL
       AS cli_migration_ledger_exists;

SELECT required.object_name,
       CASE required.object_type
           WHEN 'function' THEN to_regprocedure(required.identity) IS NOT NULL
           WHEN 'table' THEN to_regclass(required.identity) IS NOT NULL
       END AS exists
FROM (VALUES
    ('record_presenter_match', 'function', 'public.record_presenter_match(text,uuid)'),
    ('complete_presenter_registration', 'function', 'public.complete_presenter_registration(text,uuid)'),
    ('apply_competitor_ad_identity_backfill', 'function', 'public.apply_competitor_ad_identity_backfill(jsonb)'),
    ('record_admin_auth_attempt', 'function', 'public.record_admin_auth_attempt(text,boolean)'),
    ('cancel_analysis_job', 'function', 'public.cancel_analysis_job(uuid)'),
    ('admin_auth_rate_limits', 'table', 'public.admin_auth_rate_limits')
) AS required(object_name, object_type, identity)
ORDER BY required.object_name;

SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'competitor_ads'
ORDER BY ordinal_position;

SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'competitor_ads'
ORDER BY indexname;

SELECT con.conname AS constraint_name,
       con.contype AS constraint_type,
       pg_get_constraintdef(con.oid) AS definition
FROM pg_constraint con
JOIN pg_class rel ON rel.oid = con.conrelid
JOIN pg_namespace ns ON ns.oid = rel.relnamespace
WHERE ns.nspname = 'public' AND rel.relname = 'competitor_ads'
ORDER BY con.conname;

SELECT count(*) AS competitor_ads_rows,
       count(*) FILTER (WHERE ad_archive_id LIKE 'derived\_%' ESCAPE '\') AS derived_rows,
       count(*) FILTER (WHERE ad_archive_id IS NULL) AS missing_identity_rows
FROM public.competitor_ads;

SELECT count(*) AS duplicate_groups,
       coalesce(sum(row_count - 1), 0) AS duplicate_rows_beyond_first
FROM (
    SELECT count(*) AS row_count
    FROM public.competitor_ads
    WHERE ad_archive_id IS NOT NULL
    GROUP BY platform, ad_archive_id
    HAVING count(*) > 1
) duplicates;

SELECT candidate.object_name,
       rel.oid IS NOT NULL AS exists,
       CASE WHEN rel.oid IS NULL THEN NULL ELSE
           (xpath(
               '/table/row/row_count/text()',
               query_to_xml(
                   format('SELECT count(*) AS row_count FROM public.%I', candidate.object_name),
                   false,
                   true,
                   ''
               )
           ))[1]::text::bigint
       END AS exact_row_count,
       stats.last_analyze,
       stats.last_autoanalyze
FROM (VALUES ('competitor_ads_dedup_backup_009'), ('competitor_ads_bak')) candidate(object_name)
LEFT JOIN pg_class rel
  ON rel.relname = candidate.object_name
 AND rel.relnamespace = 'public'::regnamespace
LEFT JOIN pg_stat_user_tables stats ON stats.relid = rel.oid;

SELECT EXISTS (
    SELECT 1 FROM public.settings WHERE key = '__system_deploy_paused'
) AS deployment_pause_record_exists;

SELECT id, started_at, status, current_stage
FROM public.analysis_jobs
WHERE status = 'running'
   OR (status = 'waiting' AND current_stage = 'reclaim_cleanup')
ORDER BY started_at, id;

SELECT id, started_at, status
FROM public.scraper_runs
WHERE status IN ('running', 'recovering')
ORDER BY started_at, id;

COMMIT;
