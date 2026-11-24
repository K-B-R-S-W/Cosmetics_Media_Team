BEGIN;

CREATE TABLE IF NOT EXISTS public.presenter_operations (
    operation_key TEXT PRIMARY KEY,
    presenter_cluster_id UUID NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'recoverable_error')),
    sample_counted BOOLEAN NOT NULL DEFAULT false,
    error_code TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.presenter_operations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.presenter_operations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.presenter_operations TO service_role;

CREATE OR REPLACE FUNCTION public.record_presenter_match(
    p_operation_key TEXT,
    p_cluster_id UUID
)
RETURNS SETOF public.presenter_clusters
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    inserted_count INTEGER;
    existing_operation public.presenter_operations%ROWTYPE;
BEGIN
    INSERT INTO public.presenter_operations (
        operation_key, presenter_cluster_id, status, sample_counted
    ) VALUES (
        p_operation_key, p_cluster_id, 'completed', true
    ) ON CONFLICT (operation_key) DO NOTHING;

    GET DIAGNOSTICS inserted_count = ROW_COUNT;
    IF inserted_count = 1 THEN
        UPDATE public.presenter_clusters
        SET sample_count = sample_count + 1,
            updated_at = NOW()
        WHERE id = p_cluster_id;
        IF NOT FOUND THEN
            INSERT INTO public.presenter_clusters (
                id, cluster_label, sample_count, confidence
            ) VALUES (
                p_cluster_id, 'talent_' || replace(p_cluster_id::text, '-', ''), 1, 0.5
            ) ON CONFLICT (id) DO NOTHING;
            UPDATE public.presenter_operations
            SET status = 'completed', error_code = NULL, updated_at = NOW()
            WHERE operation_key = p_operation_key;
        END IF;
    ELSE
        SELECT operation.*
        INTO existing_operation
        FROM public.presenter_operations operation
        WHERE operation.operation_key = p_operation_key
        FOR UPDATE;

        IF existing_operation.presenter_cluster_id <> p_cluster_id THEN
            RAISE EXCEPTION 'presenter operation cluster mismatch'
                USING ERRCODE = '22023';
        END IF;

        INSERT INTO public.presenter_clusters (
            id, cluster_label, sample_count, confidence
        )
        SELECT p_cluster_id, 'talent_' || replace(p_cluster_id::text, '-', ''), 1, 0.5
        WHERE existing_operation.status IN ('pending', 'recoverable_error')
        ON CONFLICT (id) DO NOTHING;
        UPDATE public.presenter_operations
        SET status = 'completed', sample_counted = true, error_code = NULL, updated_at = NOW()
        WHERE operation_key = p_operation_key
          AND presenter_cluster_id = p_cluster_id
          AND status IN ('pending', 'recoverable_error');
    END IF;

    RETURN QUERY
    SELECT cluster.*
    FROM public.presenter_clusters cluster
    JOIN public.presenter_operations operation
      ON operation.presenter_cluster_id = cluster.id
    WHERE operation.operation_key = p_operation_key
      AND operation.status = 'completed';
END;
$function$;

CREATE OR REPLACE FUNCTION public.complete_presenter_registration(
    p_operation_key TEXT,
    p_cluster_id UUID
)
RETURNS SETOF public.presenter_clusters
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    existing_operation public.presenter_operations%ROWTYPE;
BEGIN
    SELECT operation.*
    INTO existing_operation
    FROM public.presenter_operations operation
    WHERE operation.operation_key = p_operation_key
    FOR UPDATE;

    IF NOT FOUND OR existing_operation.presenter_cluster_id <> p_cluster_id THEN
        RAISE EXCEPTION 'presenter registration intent missing or mismatched'
            USING ERRCODE = '22023';
    END IF;

    IF existing_operation.status <> 'completed' THEN
        INSERT INTO public.presenter_clusters (
            id, cluster_label, sample_count, confidence
        ) VALUES (
            p_cluster_id, 'talent_' || replace(p_cluster_id::text, '-', ''), 1, 0.75
        ) ON CONFLICT (id) DO NOTHING;

        UPDATE public.presenter_operations
        SET status = 'completed', sample_counted = true, error_code = NULL, updated_at = NOW()
        WHERE operation_key = p_operation_key;
    END IF;

    RETURN QUERY
    SELECT cluster.*
    FROM public.presenter_clusters cluster
    WHERE cluster.id = p_cluster_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_presenter_match(TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_presenter_match(TEXT, UUID) TO service_role;
REVOKE ALL ON FUNCTION public.complete_presenter_registration(TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_presenter_registration(TEXT, UUID) TO service_role;

COMMIT;
