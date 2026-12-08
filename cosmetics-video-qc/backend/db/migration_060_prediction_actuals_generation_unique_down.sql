BEGIN;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM public.prediction_actuals
        WHERE link_generation > 0
    ) THEN
        RAISE EXCEPTION 'Refusing to roll back migration_060: prediction_actuals contains rows with link_generation > 0';
    END IF;
END
$$;

DROP INDEX IF EXISTS public.uq_prediction_actuals_job_id;
DROP INDEX IF EXISTS public.uq_prediction_actuals_run_gen_checkpoint;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'uq_prediction_actuals_run_checkpoint'
    ) THEN
        ALTER TABLE public.prediction_actuals
            ADD CONSTRAINT uq_prediction_actuals_run_checkpoint
            UNIQUE (prediction_run_id, checkpoint);
    END IF;
END
$$;

COMMIT;
