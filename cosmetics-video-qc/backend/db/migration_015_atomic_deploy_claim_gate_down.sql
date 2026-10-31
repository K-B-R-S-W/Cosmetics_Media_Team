BEGIN;
DROP FUNCTION public.claim_next_scraper_run(TEXT);

CREATE OR REPLACE FUNCTION public.claim_next_processing_job(p_worker_id TEXT)
RETURNS SETOF public.analysis_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
    v_job public.analysis_jobs;
BEGIN
    SELECT * INTO v_job FROM public.analysis_jobs
    WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF FOUND THEN
        RETURN QUERY UPDATE public.analysis_jobs
        SET status='running', worker_id=p_worker_id, started_at=COALESCE(started_at, NOW()),
            heartbeat_at=NOW(), current_stage='claimed', progress_pct=5, updated_at=NOW()
        WHERE id=v_job.id AND status='queued' RETURNING *;
    END IF;
END
$function$;

COMMIT;
