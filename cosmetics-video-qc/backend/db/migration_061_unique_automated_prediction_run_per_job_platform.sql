BEGIN;

DROP INDEX IF EXISTS public.uq_prediction_runs_automated_job_id;

CREATE UNIQUE INDEX IF NOT EXISTS uq_prediction_runs_automated_job_platform
    ON public.prediction_runs (job_id, platform)
    WHERE run_type = 'automated_post_qc' AND job_id IS NOT NULL;

COMMIT;
