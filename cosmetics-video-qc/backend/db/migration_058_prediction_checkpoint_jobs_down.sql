BEGIN;

DROP TRIGGER IF EXISTS trg_prediction_runs_guard_insert ON public.prediction_runs;
DROP TRIGGER IF EXISTS trg_prediction_runs_guard_update ON public.prediction_runs;

DROP FUNCTION IF EXISTS public.sweep_prediction_checkpoint_jobs(TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.fail_prediction_checkpoint_job(UUID, UUID, INTEGER, TEXT, TEXT, BOOLEAN, TEXT, NUMERIC, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.complete_prediction_checkpoint_job(UUID, UUID, INTEGER, TIMESTAMPTZ, BIGINT, BIGINT, BIGINT, BIGINT, BIGINT, TEXT, NUMERIC, TIMESTAMPTZ, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.claim_due_prediction_checkpoint(TEXT, INTEGER, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.seed_prediction_checkpoint_jobs(UUID, JSONB);
DROP FUNCTION IF EXISTS public.link_prediction_post(UUID, TEXT, TEXT, TIMESTAMPTZ, JSONB);
DROP FUNCTION IF EXISTS public.prediction_runs_guard_update();
DROP FUNCTION IF EXISTS public.prediction_runs_guard_insert();

CREATE OR REPLACE FUNCTION public.unlink_prediction_post(
    p_prediction_run_id UUID,
    p_delete_actuals BOOLEAN DEFAULT false
)
RETURNS TABLE (
    prediction_run_id UUID,
    previous_url TEXT,
    previous_linked_at TIMESTAMPTZ,
    actuals_deleted BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    previous public.prediction_runs%ROWTYPE;
    deleted_count BIGINT := 0;
BEGIN
    SELECT run.*
    INTO previous
    FROM public.prediction_runs run
    WHERE run.id = p_prediction_run_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    UPDATE public.prediction_runs
    SET published_post_url = NULL,
        published_platform_post_id = NULL,
        published_at = NULL,
        post_linked_at = NULL,
        is_link_locked = false
    WHERE id = p_prediction_run_id;

    IF p_delete_actuals THEN
        DELETE FROM public.prediction_actuals
        WHERE prediction_actuals.prediction_run_id = p_prediction_run_id;
        GET DIAGNOSTICS deleted_count = ROW_COUNT;
    END IF;

    RETURN QUERY SELECT
        previous.id,
        previous.published_post_url,
        previous.post_linked_at,
        deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.unlink_prediction_post(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unlink_prediction_post(UUID, BOOLEAN) TO service_role;

DROP TABLE IF EXISTS public.prediction_checkpoint_jobs;

ALTER TABLE public.prediction_actuals
    DROP COLUMN IF EXISTS observed_age_hours,
    DROP COLUMN IF EXISTS observed_at,
    DROP COLUMN IF EXISTS request_started_at,
    DROP COLUMN IF EXISTS due_at,
    DROP COLUMN IF EXISTS job_id,
    DROP COLUMN IF EXISTS status,
    DROP COLUMN IF EXISTS link_generation;

ALTER TABLE public.prediction_runs
    DROP COLUMN IF EXISTS test_batch_id,
    DROP COLUMN IF EXISTS is_test,
    DROP COLUMN IF EXISTS link_generation;

COMMIT;
