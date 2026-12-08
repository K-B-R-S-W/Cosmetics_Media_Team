BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS uq_prediction_runs_automated_job_id
    ON public.prediction_runs (job_id)
    WHERE run_type = 'automated_post_qc' AND job_id IS NOT NULL;

COMMIT;
