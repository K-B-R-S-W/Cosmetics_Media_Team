BEGIN;

CREATE OR REPLACE FUNCTION public.cancel_analysis_job(p_job_id UUID)
RETURNS SETOF public.analysis_jobs
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
    UPDATE public.analysis_jobs
    SET status = 'cancelled',
        current_stage = 'cancelled',
        error_message = 'Cancelled by user',
        completed_at = NOW(),
        updated_at = NOW()
    WHERE id = p_job_id
      AND status IN ('queued', 'running', 'waiting')
    RETURNING *;
$function$;

REVOKE ALL ON FUNCTION public.cancel_analysis_job(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_analysis_job(UUID) TO service_role;

COMMIT;
