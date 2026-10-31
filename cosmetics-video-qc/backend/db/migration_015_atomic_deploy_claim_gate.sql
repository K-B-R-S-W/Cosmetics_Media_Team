BEGIN;

CREATE OR REPLACE FUNCTION public.claim_next_processing_job(p_worker_id TEXT)
RETURNS SETOF public.analysis_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    v_job public.analysis_jobs;
BEGIN
    IF EXISTS (
        SELECT 1 FROM public.settings
        WHERE key = '__system_deploy_paused'
          AND (value = 'true'::jsonb OR value->>'paused' = 'true')
    ) THEN
        RETURN;
    END IF;

    SELECT * INTO v_job
    FROM public.analysis_jobs
    WHERE status = 'queued'
    ORDER BY created_at ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF FOUND THEN
        RETURN QUERY
        UPDATE public.analysis_jobs
        SET status = 'running', worker_id = p_worker_id,
            started_at = COALESCE(started_at, NOW()), heartbeat_at = NOW(),
            current_stage = 'claimed', progress_pct = 5, updated_at = NOW()
        WHERE id = v_job.id AND status = 'queued'
          AND NOT EXISTS (
              SELECT 1 FROM public.settings
              WHERE key = '__system_deploy_paused'
                AND (value = 'true'::jsonb OR value->>'paused' = 'true')
          )
        RETURNING *;
    END IF;
END
$function$;

CREATE OR REPLACE FUNCTION public.claim_next_scraper_run(p_worker_id TEXT)
RETURNS SETOF public.scraper_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    v_run public.scraper_runs;
BEGIN
    IF EXISTS (
        SELECT 1 FROM public.settings
        WHERE key = '__system_deploy_paused'
          AND (value = 'true'::jsonb OR value->>'paused' = 'true')
    ) THEN
        RETURN;
    END IF;

    SELECT * INTO v_run
    FROM public.scraper_runs
    WHERE status = 'queued'
    ORDER BY started_at ASC NULLS FIRST, id ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF FOUND THEN
        RETURN QUERY
        UPDATE public.scraper_runs
        SET status = 'running', started_at = NOW(), worker_id = p_worker_id
        WHERE id = v_run.id AND status = 'queued'
          AND NOT EXISTS (
              SELECT 1 FROM public.settings
              WHERE key = '__system_deploy_paused'
                AND (value = 'true'::jsonb OR value->>'paused' = 'true')
          )
        RETURNING *;
    END IF;
END
$function$;

REVOKE ALL ON FUNCTION public.claim_next_processing_job(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_next_scraper_run(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_next_processing_job(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_next_scraper_run(TEXT) TO service_role;

COMMIT;
