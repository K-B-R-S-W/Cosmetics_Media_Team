-- ============================================================================
-- OPS SQL (NOT a migration): Prediction Checkpoint pg_cron + pg_net Scheduler
-- ============================================================================
-- Run manually by an operator in the Supabase SQL Editor ONLY AFTER:
--   1. pg_cron and pg_net extensions are enabled.
--   2. Vault secrets are created (never paste real secrets into this file):
--        - prediction_checkpoint_cron_url
--        - prediction_checkpoint_cron_secret
--        - (optional) prediction_checkpoint_vercel_bypass_secret
--   3. PREDICTION_CHECKPOINT_WORKER_ENABLED=true is deployed on the Fly worker.
--
-- Sections:
--   1. Ticks audit table + RLS/privilege lockdown
--   2. SECURITY DEFINER tick function (Vault + pg_net http_post + pruning)
--   3. Privilege verification queries (run right after sections 1-2)
--   4. Schedule commands (1-min QA vs 15-min production)
--   5. Unschedule & manual retention pruning commands
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Ticks table
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.prediction_checkpoint_cron_ticks (
    id BIGSERIAL PRIMARY KEY,
    fired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    request_id BIGINT,
    status TEXT NOT NULL,
    detail TEXT
);

CREATE INDEX IF NOT EXISTS idx_prediction_checkpoint_cron_ticks_fired_at
    ON public.prediction_checkpoint_cron_ticks (fired_at DESC);

ALTER TABLE public.prediction_checkpoint_cron_ticks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.prediction_checkpoint_cron_ticks FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.prediction_checkpoint_cron_ticks_id_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.prediction_checkpoint_cron_ticks TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.prediction_checkpoint_cron_ticks_id_seq TO service_role;

-- ----------------------------------------------------------------------------
-- 2. SECURITY DEFINER tick function
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trigger_prediction_checkpoint_tick(
    p_timeout_ms INTEGER DEFAULT 10000,
    p_retain_days INTEGER DEFAULT 14
)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_url TEXT;
    v_secret TEXT;
    v_bypass TEXT;
    v_headers JSONB;
    v_request_id BIGINT;
    v_now TIMESTAMPTZ := NOW();
    v_keep_days INTEGER := GREATEST(7, LEAST(COALESCE(p_retain_days, 14), 14));
BEGIN
    SELECT decrypted_secret
    INTO v_url
    FROM vault.decrypted_secrets
    WHERE name = 'prediction_checkpoint_cron_url'
    ORDER BY created_at DESC
    LIMIT 1;

    SELECT decrypted_secret
    INTO v_secret
    FROM vault.decrypted_secrets
    WHERE name = 'prediction_checkpoint_cron_secret'
    ORDER BY created_at DESC
    LIMIT 1;

    SELECT decrypted_secret
    INTO v_bypass
    FROM vault.decrypted_secrets
    WHERE name = 'prediction_checkpoint_vercel_bypass_secret'
    ORDER BY created_at DESC
    LIMIT 1;

    IF nullif(btrim(v_url), '') IS NULL OR nullif(btrim(v_secret), '') IS NULL THEN
        INSERT INTO public.prediction_checkpoint_cron_ticks (fired_at, request_id, status, detail)
        VALUES (v_now, NULL, 'missing_vault_secret', 'prediction_checkpoint_cron_url or prediction_checkpoint_cron_secret not found in vault');
        RETURN NULL;
    END IF;

    v_headers := jsonb_build_object(
        'Authorization', 'Bearer ' || btrim(v_secret),
        'Content-Type', 'application/json'
    );

    IF nullif(btrim(v_bypass), '') IS NOT NULL THEN
        v_headers := v_headers || jsonb_build_object('x-vercel-protection-bypass', btrim(v_bypass));
    END IF;

    SELECT net.http_post(
        url := btrim(v_url),
        headers := v_headers,
        body := '{}'::jsonb,
        timeout_milliseconds := GREATEST(1000, LEAST(COALESCE(p_timeout_ms, 10000), 30000))
    )
    INTO v_request_id;

    INSERT INTO public.prediction_checkpoint_cron_ticks (fired_at, request_id, status, detail)
    VALUES (v_now, v_request_id, 'dispatched', NULL);

    -- Record last_cron_run_at without overwriting last_tick_at written by /api/cron/prediction-checkpoints.
    INSERT INTO public.settings (key, value, updated_at)
    VALUES (
        '__system_prediction_checkpoint_cron',
        jsonb_build_object('last_cron_run_at', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
        v_now
    )
    ON CONFLICT (key) DO UPDATE
    SET value = COALESCE(public.settings.value, '{}'::jsonb)
                || jsonb_build_object('last_cron_run_at', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
        updated_at = v_now;

    -- Prune tick history outside the 7-14 day retention window.
    DELETE FROM public.prediction_checkpoint_cron_ticks
    WHERE fired_at < v_now - make_interval(days => v_keep_days);

    RETURN v_request_id;
EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.prediction_checkpoint_cron_ticks (fired_at, request_id, status, detail)
    VALUES (v_now, NULL, 'error', left(SQLERRM, 500));
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.trigger_prediction_checkpoint_tick(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_prediction_checkpoint_tick(INTEGER, INTEGER) TO service_role;

-- ----------------------------------------------------------------------------
-- 3. Privilege-check queries (expect FALSE for PUBLIC / anon / authenticated)
-- ----------------------------------------------------------------------------
/*
SELECT
    role_name,
    has_table_privilege(role_name, 'public.prediction_checkpoint_cron_ticks', 'SELECT') AS table_select,
    has_table_privilege(role_name, 'public.prediction_checkpoint_cron_ticks', 'INSERT') AS table_insert,
    has_function_privilege(role_name, 'public.trigger_prediction_checkpoint_tick(integer, integer)', 'EXECUTE') AS fn_execute
FROM unnest(ARRAY['public', 'anon', 'authenticated', 'service_role']) AS role_name;
*/

-- ----------------------------------------------------------------------------
-- 4. Schedule commands (run ONE at a time; never schedule before worker flag is ON)
-- ----------------------------------------------------------------------------
/*
-- QA verification cadence (every 1 minute):
SELECT cron.schedule(
    'prediction_checkpoint_tick',
    '* * * * *',
    $$SELECT public.trigger_prediction_checkpoint_tick(10000, 14);$$
);

-- Production steady-state cadence (every 15 minutes):
SELECT cron.unschedule('prediction_checkpoint_tick');
SELECT cron.schedule(
    'prediction_checkpoint_tick',
    '*/15 * * * *',
    $$SELECT public.trigger_prediction_checkpoint_tick(10000, 14);$$
);
*/

-- ----------------------------------------------------------------------------
-- 5. Unschedule (immediate rollback) & manual 7-14 day prune
-- ----------------------------------------------------------------------------
/*
SELECT cron.unschedule('prediction_checkpoint_tick');

-- Inspect active cron job and recent ticks:
SELECT jobid, jobname, schedule, active FROM cron.job WHERE jobname = 'prediction_checkpoint_tick';
SELECT * FROM public.prediction_checkpoint_cron_ticks ORDER BY fired_at DESC LIMIT 20;

-- Manual prune (7 to 14 days):
DELETE FROM public.prediction_checkpoint_cron_ticks WHERE fired_at < NOW() - INTERVAL '7 days';
*/
