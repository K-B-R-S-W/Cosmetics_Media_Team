BEGIN;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM public.prediction_runs
        WHERE run_type = 'automated_post_qc'
          AND job_id IS NOT NULL
        GROUP BY job_id
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION 'Refusing to roll back migration_061: at least one job has more than one automated_post_qc prediction_run';
    END IF;
END
$$;

DROP INDEX IF EXISTS public.uq_prediction_runs_automated_job_platform;

CREATE UNIQUE INDEX IF NOT EXISTS uq_prediction_runs_automated_job_id
    ON public.prediction_runs (job_id)
    WHERE run_type = 'automated_post_qc' AND job_id IS NOT NULL;

COMMIT;
