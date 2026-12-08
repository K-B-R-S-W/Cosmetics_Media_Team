BEGIN;

ALTER TABLE public.prediction_actuals
    DROP CONSTRAINT IF EXISTS uq_prediction_actuals_run_checkpoint;

CREATE UNIQUE INDEX IF NOT EXISTS uq_prediction_actuals_run_gen_checkpoint
    ON public.prediction_actuals (prediction_run_id, link_generation, checkpoint);

CREATE UNIQUE INDEX IF NOT EXISTS uq_prediction_actuals_job_id
    ON public.prediction_actuals (job_id)
    WHERE job_id IS NOT NULL;

COMMIT;
