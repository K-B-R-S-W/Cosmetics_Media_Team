BEGIN;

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
        SET sample_count = sample_count + 1, updated_at = NOW()
        WHERE id = p_cluster_id;
        IF NOT FOUND THEN
            INSERT INTO public.presenter_clusters (id, cluster_label, sample_count, confidence)
            VALUES (p_cluster_id, 'talent_' || replace(p_cluster_id::text, '-', ''), 1, 0.5)
            ON CONFLICT (id) DO NOTHING;
        END IF;
    ELSE
        SELECT operation.* INTO existing_operation
        FROM public.presenter_operations operation
        WHERE operation.operation_key = p_operation_key
        FOR UPDATE;
        IF existing_operation.presenter_cluster_id <> p_cluster_id THEN
            RAISE EXCEPTION 'presenter operation cluster mismatch' USING ERRCODE = '22023';
        END IF;
        INSERT INTO public.presenter_clusters (id, cluster_label, sample_count, confidence)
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
    JOIN public.presenter_operations operation ON operation.presenter_cluster_id = cluster.id
    WHERE operation.operation_key = p_operation_key AND operation.status = 'completed';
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
    SELECT operation.* INTO existing_operation
    FROM public.presenter_operations operation
    WHERE operation.operation_key = p_operation_key
    FOR UPDATE;
    IF NOT FOUND OR existing_operation.presenter_cluster_id <> p_cluster_id THEN
        RAISE EXCEPTION 'presenter registration intent missing or mismatched' USING ERRCODE = '22023';
    END IF;
    IF existing_operation.status <> 'completed' THEN
        INSERT INTO public.presenter_clusters (id, cluster_label, sample_count, confidence)
        VALUES (p_cluster_id, 'talent_' || replace(p_cluster_id::text, '-', ''), 1, 0.75)
        ON CONFLICT (id) DO NOTHING;
        UPDATE public.presenter_operations
        SET status = 'completed', sample_counted = true, error_code = NULL, updated_at = NOW()
        WHERE operation_key = p_operation_key;
    END IF;
    RETURN QUERY SELECT cluster.* FROM public.presenter_clusters cluster WHERE cluster.id = p_cluster_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.apply_competitor_ad_identity_backfill(p_mappings JSONB)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    item JSONB;
    affected INTEGER;
    applied_count INTEGER := 0;
    row_uuid UUID;
    old_identity TEXT;
    new_identity TEXT;
BEGIN
    IF jsonb_typeof(p_mappings) <> 'array' THEN
        RAISE EXCEPTION 'backfill mappings must be a JSON array' USING ERRCODE = '22023';
    END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(p_mappings) LOOP
        row_uuid := (item->>'row_id')::UUID;
        old_identity := NULLIF(item->>'old_identity', '');
        new_identity := NULLIF(item->>'new_identity', '');
        IF new_identity IS NULL THEN
            RAISE EXCEPTION 'backfill mapping has an empty new identity' USING ERRCODE = '22023';
        END IF;
        UPDATE public.competitor_ads
        SET ad_archive_id = new_identity
        WHERE id = row_uuid
          AND lower(trim(competitor_name)) = item->>'competitor_name'
          AND lower(trim(platform)) = item->>'platform'
          AND ad_archive_id IS NOT DISTINCT FROM old_identity;
        GET DIAGNOSTICS affected = ROW_COUNT;
        IF affected <> 1 THEN
            RAISE EXCEPTION 'backfill compare-and-swap failed for row %', row_uuid USING ERRCODE = '40001';
        END IF;
        applied_count := applied_count + 1;
    END LOOP;
    RETURN applied_count;
END;
$function$;

CREATE TABLE IF NOT EXISTS public.admin_auth_rate_limits (
    client_fingerprint TEXT PRIMARY KEY CHECK (length(client_fingerprint) = 64),
    failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
    window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    blocked_until TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.admin_auth_rate_limits ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.record_admin_auth_attempt(p_fingerprint TEXT, p_success BOOLEAN)
RETURNS TABLE(allowed BOOLEAN, retry_after_seconds INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    state public.admin_auth_rate_limits%ROWTYPE;
    now_at TIMESTAMPTZ := clock_timestamp();
    next_attempts INTEGER;
BEGIN
    IF p_fingerprint !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid admin client fingerprint' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.admin_auth_rate_limits(client_fingerprint, failed_attempts, window_started_at, updated_at)
    VALUES (p_fingerprint, 0, now_at, now_at)
    ON CONFLICT (client_fingerprint) DO NOTHING;
    SELECT limits.* INTO state
    FROM public.admin_auth_rate_limits limits
    WHERE limits.client_fingerprint = p_fingerprint
    FOR UPDATE;
    IF state.blocked_until IS NOT NULL AND state.blocked_until > now_at THEN
        RETURN QUERY SELECT false, GREATEST(1, CEIL(EXTRACT(EPOCH FROM state.blocked_until - now_at))::INTEGER);
        RETURN;
    END IF;
    IF p_success THEN
        DELETE FROM public.admin_auth_rate_limits WHERE client_fingerprint = p_fingerprint;
        RETURN QUERY SELECT true, 0;
        RETURN;
    END IF;
    IF state.window_started_at <= now_at - INTERVAL '15 minutes' THEN
        state.failed_attempts := 0;
        state.window_started_at := now_at;
    END IF;
    next_attempts := state.failed_attempts + 1;
    UPDATE public.admin_auth_rate_limits
    SET failed_attempts = next_attempts,
        window_started_at = state.window_started_at,
        blocked_until = CASE WHEN next_attempts >= 5 THEN now_at + INTERVAL '15 minutes' ELSE NULL END,
        updated_at = now_at
    WHERE client_fingerprint = p_fingerprint;
    IF next_attempts >= 5 THEN
        RETURN QUERY SELECT false, 900;
    ELSE
        RETURN QUERY SELECT true, 0;
    END IF;
END;
$function$;

REVOKE ALL ON public.admin_auth_rate_limits FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.admin_auth_rate_limits TO service_role;
REVOKE ALL ON FUNCTION public.record_presenter_match(TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_presenter_registration(TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_competitor_ad_identity_backfill(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_admin_auth_attempt(TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unlink_prediction_post(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_presenter_match(TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_presenter_registration(TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_competitor_ad_identity_backfill(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_admin_auth_attempt(TEXT, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.unlink_prediction_post(UUID, BOOLEAN) TO service_role;

DO $defaults$
DECLARE owner_name TEXT;
BEGIN
    FOR owner_name IN
        SELECT DISTINCT pg_get_userbyid(c.relowner) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
        UNION SELECT DISTINCT pg_get_userbyid(p.proowner) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
        UNION SELECT DISTINCT pg_get_userbyid(d.defaclrole) FROM pg_default_acl d JOIN pg_namespace n ON n.oid=d.defaclnamespace WHERE n.nspname='public'
        UNION SELECT current_user
    LOOP
        IF pg_has_role(current_user, owner_name, 'MEMBER') THEN
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated', owner_name);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated', owner_name);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated', owner_name);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT ALL ON TABLES TO service_role', owner_name);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role', owner_name);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role', owner_name);
        END IF;
    END LOOP;
END
$defaults$;

COMMIT;
