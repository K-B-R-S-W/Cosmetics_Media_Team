BEGIN;

ALTER TABLE public.analysis_jobs
    ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;

DO $constraint$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'analysis_jobs_attempts_range') THEN
        ALTER TABLE public.analysis_jobs ADD CONSTRAINT analysis_jobs_attempts_range CHECK (attempts BETWEEN 0 AND 3);
    END IF;
END
$constraint$;

CREATE INDEX IF NOT EXISTS idx_analysis_jobs_reclaim
    ON public.analysis_jobs(status, heartbeat_at, worker_id, attempts);

CREATE OR REPLACE FUNCTION public.begin_reclaim_processing_job(
    p_job_id UUID, p_old_worker_id TEXT, p_old_attempts INTEGER, p_recovery_worker_id TEXT
) RETURNS SETOF public.analysis_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    RETURN QUERY
    UPDATE public.analysis_jobs
       SET status = 'waiting', current_stage = 'reclaim_cleanup', progress_pct = 0,
           attempts = attempts + 1, worker_id = p_recovery_worker_id,
           heartbeat_at = now(), completed_at = NULL, updated_at = now()
     WHERE id = p_job_id AND status = 'running'
       AND worker_id = p_old_worker_id AND attempts = p_old_attempts AND attempts < 3
    RETURNING *;
END;
$$;

CREATE OR REPLACE FUNCTION public.adopt_waiting_reclaim(
    p_job_id UUID, p_old_worker_id TEXT, p_attempts INTEGER, p_recovery_worker_id TEXT
) RETURNS SETOF public.analysis_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    RETURN QUERY
    UPDATE public.analysis_jobs
       SET worker_id = p_recovery_worker_id, heartbeat_at = now(), updated_at = now()
     WHERE id = p_job_id AND status = 'waiting' AND current_stage = 'reclaim_cleanup'
       AND worker_id = p_old_worker_id AND attempts = p_attempts
    RETURNING *;
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_reclaim_processing_job(
    p_job_id UUID, p_recovery_worker_id TEXT, p_attempts INTEGER
) RETURNS SETOF public.analysis_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    RETURN QUERY
    UPDATE public.analysis_jobs
       SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'queued' END,
           current_stage = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'queued' END,
           progress_pct = 0,
           error_message = CASE WHEN attempts >= 3 THEN 'Maximum recovery attempts reached' ELSE NULL END,
           completed_at = CASE WHEN attempts >= 3 THEN now() ELSE NULL END,
           worker_id = NULL, heartbeat_at = NULL, updated_at = now()
     WHERE id = p_job_id AND status = 'waiting' AND current_stage = 'reclaim_cleanup'
       AND worker_id = p_recovery_worker_id AND attempts = p_attempts
    RETURNING *;
END;
$$;

REVOKE ALL ON FUNCTION public.begin_reclaim_processing_job(UUID,TEXT,INTEGER,TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.adopt_waiting_reclaim(UUID,TEXT,INTEGER,TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_reclaim_processing_job(UUID,TEXT,INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_reclaim_processing_job(UUID,TEXT,INTEGER,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.adopt_waiting_reclaim(UUID,TEXT,INTEGER,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_reclaim_processing_job(UUID,TEXT,INTEGER) TO service_role;

COMMIT;
