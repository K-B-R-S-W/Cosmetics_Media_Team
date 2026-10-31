-- Atomically unlink a published prediction and optionally remove its actuals.
BEGIN;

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

COMMIT;
