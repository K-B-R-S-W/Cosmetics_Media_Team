BEGIN;

ALTER TABLE public.prediction_runs
    ADD COLUMN IF NOT EXISTS link_generation INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS test_batch_id UUID;

UPDATE public.prediction_runs
SET link_generation = 1
WHERE link_generation = 0
  AND nullif(btrim(published_post_url), '') IS NOT NULL;

ALTER TABLE public.prediction_actuals
    ADD COLUMN IF NOT EXISTS link_generation INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'legacy_unverified',
    ADD COLUMN IF NOT EXISTS job_id UUID,
    ADD COLUMN IF NOT EXISTS due_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS request_started_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS observed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS observed_age_hours NUMERIC(10, 3);

CREATE TABLE IF NOT EXISTS public.prediction_checkpoint_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    prediction_run_id UUID NOT NULL REFERENCES public.prediction_runs(id) ON DELETE CASCADE,
    link_generation INTEGER NOT NULL CHECK (link_generation > 0),
    checkpoint TEXT NOT NULL CHECK (checkpoint IN ('24h', '72h', '7d', '30d')),
    published_post_url TEXT NOT NULL,
    platform TEXT NOT NULL,
    published_at TIMESTAMPTZ NOT NULL,
    due_at TIMESTAMPTZ NOT NULL,
    grace_ends_at TIMESTAMPTZ NOT NULL,
    late_ends_at TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'retry', 'running', 'succeeded', 'failed', 'missed', 'cancelled', 'unsupported')
    ),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 5),
    next_attempt_at TIMESTAMPTZ,
    catch_up BOOLEAN NOT NULL DEFAULT false,
    lease_token UUID,
    worker_id TEXT,
    locked_until TIMESTAMPTZ,
    request_started_at TIMESTAMPTZ,
    observed_at TIMESTAMPTZ,
    last_error_code TEXT,
    last_error_message TEXT,
    apify_run_id TEXT,
    apify_cost_usd NUMERIC(10, 6),
    attempt_log JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_prediction_checkpoint_jobs_run_gen_cp UNIQUE (prediction_run_id, link_generation, checkpoint)
);

CREATE INDEX IF NOT EXISTS idx_prediction_checkpoint_jobs_claimable
    ON public.prediction_checkpoint_jobs (status, due_at, next_attempt_at)
    WHERE status IN ('pending', 'retry');

CREATE INDEX IF NOT EXISTS idx_prediction_checkpoint_jobs_running_lease
    ON public.prediction_checkpoint_jobs (locked_until)
    WHERE status = 'running';

CREATE INDEX IF NOT EXISTS idx_prediction_checkpoint_jobs_run_gen
    ON public.prediction_checkpoint_jobs (prediction_run_id, link_generation);

ALTER TABLE public.prediction_checkpoint_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.prediction_checkpoint_jobs FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.prediction_checkpoint_jobs TO service_role;

DO $policy$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'prediction_checkpoint_jobs'
          AND policyname = 'prediction_checkpoint_jobs_service_role_all'
    ) THEN
        CREATE POLICY prediction_checkpoint_jobs_service_role_all
            ON public.prediction_checkpoint_jobs
            FOR ALL
            TO service_role
            USING (true)
            WITH CHECK (true);
    END IF;
END
$policy$;

CREATE OR REPLACE FUNCTION public.prediction_runs_guard_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF nullif(btrim(NEW.published_post_url), '') IS NOT NULL THEN
        RAISE EXCEPTION 'prediction_runs cannot be inserted with a non-blank published_post_url; use link_prediction_post';
    END IF;
    NEW.link_generation := 0;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prediction_runs_guard_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_old_linked BOOLEAN := nullif(btrim(OLD.published_post_url), '') IS NOT NULL;
    v_new_linked BOOLEAN := nullif(btrim(NEW.published_post_url), '') IS NOT NULL;
BEGIN
    IF NEW.is_test IS DISTINCT FROM OLD.is_test THEN
        RAISE EXCEPTION 'prediction_runs.is_test is immutable after insert';
    END IF;

    IF v_old_linked AND v_new_linked THEN
        IF NEW.published_post_url IS DISTINCT FROM OLD.published_post_url
           OR NEW.published_at IS DISTINCT FROM OLD.published_at
           OR NEW.platform IS DISTINCT FROM OLD.platform THEN
            RAISE EXCEPTION 'cannot modify published_post_url, published_at, or platform of a linked prediction_run';
        END IF;
        IF NEW.link_generation IS DISTINCT FROM OLD.link_generation THEN
            RAISE EXCEPTION 'prediction_runs.link_generation cannot be edited directly';
        END IF;
        RETURN NEW;
    END IF;

    IF (NOT v_old_linked) AND v_new_linked THEN
        IF NEW.run_type IS DISTINCT FROM 'automated_post_qc' THEN
            RAISE EXCEPTION 'only automated_post_qc prediction_runs can be linked';
        END IF;
        NEW.link_generation := OLD.link_generation + 1;
        RETURN NEW;
    END IF;

    IF NEW.link_generation IS DISTINCT FROM OLD.link_generation THEN
        RAISE EXCEPTION 'prediction_runs.link_generation cannot be edited directly';
    END IF;

    IF v_old_linked AND (NOT v_new_linked) THEN
        UPDATE public.prediction_checkpoint_jobs
        SET status = 'cancelled',
            lease_token = NULL,
            worker_id = NULL,
            locked_until = NULL,
            next_attempt_at = NULL,
            last_error_code = 'unlinked',
            updated_at = NOW()
        WHERE prediction_run_id = OLD.id
          AND link_generation = OLD.link_generation
          AND status IN ('pending', 'retry', 'running');
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trg_prediction_runs_guard_insert
    BEFORE INSERT ON public.prediction_runs
    FOR EACH ROW
    EXECUTE FUNCTION public.prediction_runs_guard_insert();

CREATE OR REPLACE TRIGGER trg_prediction_runs_guard_update
    BEFORE UPDATE ON public.prediction_runs
    FOR EACH ROW
    EXECUTE FUNCTION public.prediction_runs_guard_update();

CREATE OR REPLACE FUNCTION public.link_prediction_post(
    p_prediction_run_id UUID,
    p_published_post_url TEXT,
    p_published_platform_post_id TEXT DEFAULT NULL,
    p_published_at TIMESTAMPTZ DEFAULT NULL,
    p_jobs JSONB DEFAULT '[]'::jsonb
)
RETURNS TABLE (
    outcome TEXT,
    prediction_run_id UUID,
    job_id UUID,
    link_generation INTEGER,
    published_post_url TEXT,
    published_platform_post_id TEXT,
    published_at TIMESTAMPTZ,
    post_linked_at TIMESTAMPTZ,
    is_link_locked BOOLEAN,
    jobs_created INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_run public.prediction_runs%ROWTYPE;
    v_updated public.prediction_runs%ROWTYPE;
    v_now TIMESTAMPTZ := NOW();
    v_url TEXT := nullif(btrim(p_published_post_url), '');
    v_plat_id TEXT := nullif(btrim(p_published_platform_post_id), '');
    v_item JSONB;
    v_jobs_inserted INTEGER := 0;
    v_rc INTEGER := 0;
BEGIN
    IF v_url IS NULL THEN
        RAISE EXCEPTION 'published_post_url is required';
    END IF;

    IF p_published_at IS NULL THEN
        RAISE EXCEPTION 'published_at is required';
    END IF;

    SELECT run.*
    INTO v_run
    FROM public.prediction_runs run
    WHERE run.id = p_prediction_run_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT 'not_found', NULL::UUID, NULL::UUID, NULL::INTEGER, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, NULL::BOOLEAN, 0;
        RETURN;
    END IF;

    IF v_run.run_type IS DISTINCT FROM 'automated_post_qc' THEN
        RETURN QUERY SELECT 'invalid_run_type', v_run.id, v_run.job_id, v_run.link_generation, v_run.published_post_url, v_run.published_platform_post_id, v_run.published_at, v_run.post_linked_at, COALESCE(v_run.is_link_locked, false), 0;
        RETURN;
    END IF;

    IF nullif(btrim(v_run.published_post_url), '') IS NOT NULL OR COALESCE(v_run.is_link_locked, false) THEN
        RETURN QUERY SELECT 'conflict', v_run.id, v_run.job_id, v_run.link_generation, v_run.published_post_url, v_run.published_platform_post_id, v_run.published_at, v_run.post_linked_at, COALESCE(v_run.is_link_locked, false), 0;
        RETURN;
    END IF;

    UPDATE public.prediction_runs
    SET published_post_url = v_url,
        published_platform_post_id = v_plat_id,
        published_at = p_published_at,
        post_linked_at = v_now,
        is_link_locked = true
    WHERE id = p_prediction_run_id
    RETURNING * INTO v_updated;

    IF p_jobs IS NOT NULL AND jsonb_typeof(p_jobs) = 'array' THEN
        FOR v_item IN SELECT value FROM jsonb_array_elements(p_jobs)
        LOOP
            INSERT INTO public.prediction_checkpoint_jobs (
                prediction_run_id,
                link_generation,
                checkpoint,
                published_post_url,
                platform,
                published_at,
                due_at,
                grace_ends_at,
                late_ends_at,
                status
            ) VALUES (
                v_updated.id,
                v_updated.link_generation,
                v_item->>'checkpoint',
                v_updated.published_post_url,
                v_updated.platform,
                v_updated.published_at,
                (v_item->>'due_at')::timestamptz,
                (v_item->>'grace_ends_at')::timestamptz,
                (v_item->>'late_ends_at')::timestamptz,
                COALESCE(v_item->>'status', 'pending')
            )
            ON CONFLICT ON CONSTRAINT uq_prediction_checkpoint_jobs_run_gen_cp DO NOTHING;
            GET DIAGNOSTICS v_rc = ROW_COUNT;
            v_jobs_inserted := v_jobs_inserted + v_rc;
        END LOOP;
    END IF;

    RETURN QUERY SELECT
        'linked',
        v_updated.id,
        v_updated.job_id,
        v_updated.link_generation,
        v_updated.published_post_url,
        v_updated.published_platform_post_id,
        v_updated.published_at,
        v_updated.post_linked_at,
        v_updated.is_link_locked,
        v_jobs_inserted;
END;
$$;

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

    UPDATE public.prediction_checkpoint_jobs
    SET status = 'cancelled',
        lease_token = NULL,
        worker_id = NULL,
        locked_until = NULL,
        next_attempt_at = NULL,
        last_error_code = 'unlinked',
        updated_at = NOW()
    WHERE prediction_checkpoint_jobs.prediction_run_id = p_prediction_run_id
      AND prediction_checkpoint_jobs.link_generation = previous.link_generation
      AND prediction_checkpoint_jobs.status IN ('pending', 'retry', 'running');

    IF p_delete_actuals THEN
        DELETE FROM public.prediction_actuals
        WHERE prediction_actuals.prediction_run_id = p_prediction_run_id
          AND prediction_actuals.link_generation = previous.link_generation;
        GET DIAGNOSTICS deleted_count = ROW_COUNT;
    END IF;

    RETURN QUERY SELECT
        previous.id,
        previous.published_post_url,
        previous.post_linked_at,
        deleted_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.seed_prediction_checkpoint_jobs(
    p_prediction_run_id UUID,
    p_jobs JSONB
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_run public.prediction_runs%ROWTYPE;
    v_item JSONB;
    v_inserted INTEGER := 0;
    v_rc INTEGER := 0;
BEGIN
    SELECT run.*
    INTO v_run
    FROM public.prediction_runs run
    WHERE run.id = p_prediction_run_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN 0;
    END IF;

    IF nullif(btrim(v_run.published_post_url), '') IS NULL OR v_run.published_at IS NULL OR v_run.link_generation <= 0 THEN
        RETURN 0;
    END IF;

    IF p_jobs IS NULL OR jsonb_typeof(p_jobs) <> 'array' THEN
        RETURN 0;
    END IF;

    FOR v_item IN SELECT value FROM jsonb_array_elements(p_jobs)
    LOOP
        INSERT INTO public.prediction_checkpoint_jobs (
            prediction_run_id,
            link_generation,
            checkpoint,
            published_post_url,
            platform,
            published_at,
            due_at,
            grace_ends_at,
            late_ends_at,
            status
        ) VALUES (
            v_run.id,
            v_run.link_generation,
            v_item->>'checkpoint',
            v_run.published_post_url,
            v_run.platform,
            v_run.published_at,
            (v_item->>'due_at')::timestamptz,
            (v_item->>'grace_ends_at')::timestamptz,
            (v_item->>'late_ends_at')::timestamptz,
            COALESCE(v_item->>'status', 'pending')
        )
        ON CONFLICT ON CONSTRAINT uq_prediction_checkpoint_jobs_run_gen_cp DO NOTHING;
        GET DIAGNOSTICS v_rc = ROW_COUNT;
        v_inserted := v_inserted + v_rc;
    END LOOP;

    RETURN v_inserted;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_due_prediction_checkpoint(
    p_worker_id TEXT,
    p_lease_seconds INTEGER DEFAULT 1800,
    p_now TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
    id UUID,
    prediction_run_id UUID,
    link_generation INTEGER,
    checkpoint TEXT,
    published_post_url TEXT,
    platform TEXT,
    published_at TIMESTAMPTZ,
    due_at TIMESTAMPTZ,
    grace_ends_at TIMESTAMPTZ,
    late_ends_at TIMESTAMPTZ,
    status TEXT,
    attempts INTEGER,
    catch_up BOOLEAN,
    lease_token UUID,
    worker_id TEXT,
    locked_until TIMESTAMPTZ,
    request_started_at TIMESTAMPTZ,
    is_test BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_job_id UUID;
    v_eff_now TIMESTAMPTZ;
    v_is_test BOOLEAN;
    v_prev_status TEXT;
    v_prev_attempts INTEGER;
    v_grace_ends TIMESTAMPTZ;
    v_new_catch_up BOOLEAN;
    v_locked_until TIMESTAMPTZ;
    v_lease_token UUID := gen_random_uuid();
BEGIN
    SELECT
        j.id,
        CASE WHEN r.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END,
        r.is_test,
        j.status,
        j.attempts,
        j.grace_ends_at
    INTO v_job_id, v_eff_now, v_is_test, v_prev_status, v_prev_attempts, v_grace_ends
    FROM public.prediction_checkpoint_jobs j
    JOIN public.prediction_runs r ON r.id = j.prediction_run_id
    WHERE r.link_generation = j.link_generation
      AND nullif(btrim(r.published_post_url), '') IS NOT NULL
      AND (
          (
              j.status IN ('pending', 'retry')
              AND j.due_at <= (CASE WHEN r.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END)
              AND (j.next_attempt_at IS NULL OR j.next_attempt_at <= (CASE WHEN r.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END))
              AND (
                  (
                      (CASE WHEN r.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END) <= j.grace_ends_at
                      AND j.attempts < 5
                  )
                  OR (
                      j.status = 'pending'
                      AND j.attempts = 0
                      AND (CASE WHEN r.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END) > j.grace_ends_at
                      AND (CASE WHEN r.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END) < j.late_ends_at
                  )
              )
          )
          OR (
              j.status = 'running'
              AND j.locked_until IS NOT NULL
              AND j.locked_until <= (CASE WHEN r.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END)
              AND NOT j.catch_up
              AND j.attempts < 5
              AND (CASE WHEN r.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END) <= j.grace_ends_at
          )
      )
    ORDER BY j.due_at ASC, j.id ASC
    LIMIT 1
    FOR UPDATE OF j SKIP LOCKED;

    IF v_job_id IS NULL THEN
        RETURN;
    END IF;

    v_new_catch_up := (v_prev_status = 'pending' AND v_prev_attempts = 0 AND v_eff_now > v_grace_ends);
    v_locked_until := v_eff_now + make_interval(secs => GREATEST(1, COALESCE(p_lease_seconds, 1800)));

    RETURN QUERY
    UPDATE public.prediction_checkpoint_jobs j
    SET status = 'running',
        attempts = j.attempts + 1,
        catch_up = (j.catch_up OR v_new_catch_up),
        lease_token = v_lease_token,
        worker_id = p_worker_id,
        locked_until = v_locked_until,
        request_started_at = v_eff_now,
        updated_at = v_eff_now
    WHERE j.id = v_job_id
    RETURNING
        j.id,
        j.prediction_run_id,
        j.link_generation,
        j.checkpoint,
        j.published_post_url,
        j.platform,
        j.published_at,
        j.due_at,
        j.grace_ends_at,
        j.late_ends_at,
        j.status,
        j.attempts,
        j.catch_up,
        j.lease_token,
        j.worker_id,
        j.locked_until,
        j.request_started_at,
        v_is_test;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_prediction_checkpoint_job(
    p_job_id UUID,
    p_lease_token UUID,
    p_expected_generation INTEGER,
    p_observed_at TIMESTAMPTZ,
    p_actual_views BIGINT,
    p_actual_likes BIGINT DEFAULT NULL,
    p_actual_comments BIGINT DEFAULT NULL,
    p_actual_shares BIGINT DEFAULT NULL,
    p_actual_saves BIGINT DEFAULT NULL,
    p_apify_run_id TEXT DEFAULT NULL,
    p_apify_cost_usd NUMERIC DEFAULT NULL,
    p_request_started_at TIMESTAMPTZ DEFAULT NULL,
    p_now TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
    ok BOOLEAN,
    reason TEXT,
    actual_id UUID,
    actual_status TEXT,
    job_status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_run_id_fk UUID;
    v_job public.prediction_checkpoint_jobs%ROWTYPE;
    v_run public.prediction_runs%ROWTYPE;
    v_eff_now TIMESTAMPTZ;
    v_actual_status TEXT;
    v_actual_id UUID;
    v_likes BIGINT := COALESCE(p_actual_likes, 0);
    v_comments BIGINT := COALESCE(p_actual_comments, 0);
    v_shares BIGINT := COALESCE(p_actual_shares, 0);
    v_saves BIGINT := COALESCE(p_actual_saves, 0);
    v_eng_rate NUMERIC(6, 4);
    v_within BOOLEAN;
    v_p50_base NUMERIC;
    v_error_pct NUMERIC(6, 2);
    v_age_hours NUMERIC(10, 3);
    v_run_id TEXT;
    v_cost NUMERIC(10, 6);
    v_entry JSONB;
    v_log JSONB;
BEGIN
    SELECT j.prediction_run_id
    INTO v_run_id_fk
    FROM public.prediction_checkpoint_jobs j
    WHERE j.id = p_job_id;

    IF NOT FOUND THEN
        RETURN QUERY SELECT false, 'job_not_found', NULL::UUID, NULL::TEXT, NULL::TEXT;
        RETURN;
    END IF;

    SELECT r.*
    INTO v_run
    FROM public.prediction_runs r
    WHERE r.id = v_run_id_fk
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT false, 'job_not_found', NULL::UUID, NULL::TEXT, NULL::TEXT;
        RETURN;
    END IF;

    SELECT j.*
    INTO v_job
    FROM public.prediction_checkpoint_jobs j
    WHERE j.id = p_job_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT false, 'job_not_found', NULL::UUID, NULL::TEXT, NULL::TEXT;
        RETURN;
    END IF;

    v_eff_now := CASE WHEN v_run.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END;

    IF v_job.status <> 'running' THEN
        RETURN QUERY SELECT false, 'not_running', NULL::UUID, NULL::TEXT, v_job.status;
        RETURN;
    END IF;

    IF v_job.lease_token IS DISTINCT FROM p_lease_token THEN
        RETURN QUERY SELECT false, 'lease_token_mismatch', NULL::UUID, NULL::TEXT, v_job.status;
        RETURN;
    END IF;

    IF v_job.locked_until IS NULL OR v_eff_now >= v_job.locked_until THEN
        RETURN QUERY SELECT false, 'lease_expired', NULL::UUID, NULL::TEXT, v_job.status;
        RETURN;
    END IF;

    IF v_run.link_generation <> p_expected_generation OR v_job.link_generation <> p_expected_generation THEN
        RETURN QUERY SELECT false, 'generation_mismatch', NULL::UUID, NULL::TEXT, v_job.status;
        RETURN;
    END IF;

    IF nullif(btrim(v_run.published_post_url), '') IS NULL THEN
        RETURN QUERY SELECT false, 'run_unlinked', NULL::UUID, NULL::TEXT, v_job.status;
        RETURN;
    END IF;

    IF p_actual_views IS NULL THEN
        RETURN QUERY SELECT false, 'views_required', NULL::UUID, NULL::TEXT, v_job.status;
        RETURN;
    END IF;

    IF p_observed_at IS NULL THEN
        RETURN QUERY SELECT false, 'observed_at_required', NULL::UUID, NULL::TEXT, v_job.status;
        RETURN;
    END IF;

    v_run_id := COALESCE(p_apify_run_id, v_job.apify_run_id);
    v_cost := COALESCE(p_apify_cost_usd, v_job.apify_cost_usd);

    IF p_observed_at < v_job.due_at THEN
        v_entry := jsonb_build_object(
            'attempt', v_job.attempts,
            'at', v_eff_now,
            'outcome', 'failed',
            'error_code', 'observed_before_due'
        );
        SELECT COALESCE(jsonb_agg(elem ORDER BY ord), '[]'::jsonb) INTO v_log
        FROM (
            SELECT elem, ord
            FROM jsonb_array_elements(COALESCE(v_job.attempt_log, '[]'::jsonb) || jsonb_build_array(v_entry)) WITH ORDINALITY AS t(elem, ord)
            ORDER BY ord DESC
            LIMIT 10
        ) sub;

        UPDATE public.prediction_checkpoint_jobs
        SET status = 'failed',
            observed_at = p_observed_at,
            last_error_code = 'observed_before_due',
            apify_run_id = v_run_id,
            apify_cost_usd = v_cost,
            lease_token = NULL,
            locked_until = NULL,
            attempt_log = v_log,
            updated_at = v_eff_now
        WHERE id = v_job.id;

        RETURN QUERY SELECT false, 'observed_before_due', NULL::UUID, NULL::TEXT, 'failed';
        RETURN;
    END IF;

    IF p_observed_at >= v_job.late_ends_at THEN
        v_entry := jsonb_build_object(
            'attempt', v_job.attempts,
            'at', v_eff_now,
            'outcome', 'failed',
            'error_code', 'observed_after_window'
        );
        SELECT COALESCE(jsonb_agg(elem ORDER BY ord), '[]'::jsonb) INTO v_log
        FROM (
            SELECT elem, ord
            FROM jsonb_array_elements(COALESCE(v_job.attempt_log, '[]'::jsonb) || jsonb_build_array(v_entry)) WITH ORDINALITY AS t(elem, ord)
            ORDER BY ord DESC
            LIMIT 10
        ) sub;

        UPDATE public.prediction_checkpoint_jobs
        SET status = 'failed',
            observed_at = p_observed_at,
            last_error_code = 'observed_after_window',
            apify_run_id = v_run_id,
            apify_cost_usd = v_cost,
            lease_token = NULL,
            locked_until = NULL,
            attempt_log = v_log,
            updated_at = v_eff_now
        WHERE id = v_job.id;

        RETURN QUERY SELECT false, 'observed_after_window', NULL::UUID, NULL::TEXT, 'failed';
        RETURN;
    END IF;

    IF p_observed_at <= v_job.grace_ends_at THEN
        v_actual_status := 'on_time';
    ELSE
        v_actual_status := 'late';
    END IF;

    v_eng_rate := CASE
        WHEN p_actual_views > 0 THEN LEAST(99.9999, ROUND(((v_likes + v_comments + v_shares + v_saves)::numeric / p_actual_views::numeric), 4))
        ELSE 0.0
    END;
    v_within := CASE
        WHEN v_run.p25_views IS NOT NULL AND v_run.p75_views IS NOT NULL THEN
            (p_actual_views >= v_run.p25_views AND p_actual_views <= v_run.p75_views)
        ELSE NULL
    END;
    v_p50_base := CASE
        WHEN v_run.p50_views IS NOT NULL THEN v_run.p50_views::numeric
        WHEN v_run.p25_views IS NOT NULL AND v_run.p75_views IS NOT NULL THEN (v_run.p25_views + v_run.p75_views)::numeric / 2.0
        ELSE 0.0
    END;
    v_error_pct := CASE
        WHEN v_p50_base > 0 THEN LEAST(9999.9, ROUND((ABS(p_actual_views::numeric - v_p50_base) / v_p50_base) * 100.0, 1))
        ELSE 0.0
    END;
    v_age_hours := ROUND((EXTRACT(EPOCH FROM (p_observed_at - v_job.published_at)) / 3600.0)::numeric, 3);

    INSERT INTO public.prediction_actuals (
        prediction_run_id,
        link_generation,
        checkpoint,
        status,
        job_id,
        due_at,
        request_started_at,
        observed_at,
        observed_age_hours,
        recorded_at,
        actual_views,
        actual_likes,
        actual_comments,
        actual_shares,
        actual_saves,
        actual_engagement_rate,
        within_predicted_range,
        error_pct
    ) VALUES (
        v_job.prediction_run_id,
        v_job.link_generation,
        v_job.checkpoint,
        v_actual_status,
        v_job.id,
        v_job.due_at,
        COALESCE(p_request_started_at, v_job.request_started_at),
        p_observed_at,
        v_age_hours,
        v_eff_now,
        p_actual_views,
        v_likes,
        v_comments,
        v_shares,
        v_saves,
        v_eng_rate,
        v_within,
        v_error_pct
    )
    RETURNING id INTO v_actual_id;

    v_entry := jsonb_build_object(
        'attempt', v_job.attempts,
        'at', v_eff_now,
        'outcome', 'succeeded',
        'actual_status', v_actual_status
    );
    SELECT COALESCE(jsonb_agg(elem ORDER BY ord), '[]'::jsonb) INTO v_log
    FROM (
        SELECT elem, ord
        FROM jsonb_array_elements(COALESCE(v_job.attempt_log, '[]'::jsonb) || jsonb_build_array(v_entry)) WITH ORDINALITY AS t(elem, ord)
        ORDER BY ord DESC
        LIMIT 10
    ) sub;

    UPDATE public.prediction_checkpoint_jobs
    SET status = 'succeeded',
        observed_at = p_observed_at,
        last_error_code = NULL,
        last_error_message = NULL,
        apify_run_id = v_run_id,
        apify_cost_usd = v_cost,
        lease_token = NULL,
        locked_until = NULL,
        next_attempt_at = NULL,
        attempt_log = v_log,
        updated_at = v_eff_now
    WHERE id = v_job.id;

    RETURN QUERY SELECT true, 'completed', v_actual_id, v_actual_status, 'succeeded';
END;
$$;

CREATE OR REPLACE FUNCTION public.fail_prediction_checkpoint_job(
    p_job_id UUID,
    p_lease_token UUID,
    p_expected_generation INTEGER,
    p_error_code TEXT,
    p_error_message TEXT DEFAULT NULL,
    p_retryable BOOLEAN DEFAULT true,
    p_apify_run_id TEXT DEFAULT NULL,
    p_apify_cost_usd NUMERIC DEFAULT NULL,
    p_now TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
    ok BOOLEAN,
    reason TEXT,
    job_status TEXT,
    next_attempt_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_run_id_fk UUID;
    v_job public.prediction_checkpoint_jobs%ROWTYPE;
    v_run public.prediction_runs%ROWTYPE;
    v_eff_now TIMESTAMPTZ;
    v_delays INTEGER[] := ARRAY[900, 3600, 10800, 21600];
    v_delay_sec INTEGER;
    v_candidate TIMESTAMPTZ;
    v_next_status TEXT;
    v_next_attempt TIMESTAMPTZ := NULL;
    v_err_msg TEXT := left(p_error_message, 500);
    v_run_id TEXT;
    v_cost NUMERIC(10, 6);
    v_entry JSONB;
    v_log JSONB;
BEGIN
    SELECT j.prediction_run_id
    INTO v_run_id_fk
    FROM public.prediction_checkpoint_jobs j
    WHERE j.id = p_job_id;

    IF NOT FOUND THEN
        RETURN QUERY SELECT false, 'job_not_found', NULL::TEXT, NULL::TIMESTAMPTZ;
        RETURN;
    END IF;

    SELECT r.*
    INTO v_run
    FROM public.prediction_runs r
    WHERE r.id = v_run_id_fk
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT false, 'job_not_found', NULL::TEXT, NULL::TIMESTAMPTZ;
        RETURN;
    END IF;

    SELECT j.*
    INTO v_job
    FROM public.prediction_checkpoint_jobs j
    WHERE j.id = p_job_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT false, 'job_not_found', NULL::TEXT, NULL::TIMESTAMPTZ;
        RETURN;
    END IF;

    v_eff_now := CASE WHEN v_run.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END;

    IF v_job.status <> 'running' THEN
        RETURN QUERY SELECT false, 'not_running', v_job.status, v_job.next_attempt_at;
        RETURN;
    END IF;

    IF v_job.lease_token IS DISTINCT FROM p_lease_token THEN
        RETURN QUERY SELECT false, 'lease_token_mismatch', v_job.status, v_job.next_attempt_at;
        RETURN;
    END IF;

    IF v_job.locked_until IS NULL OR v_eff_now >= v_job.locked_until THEN
        RETURN QUERY SELECT false, 'lease_expired', v_job.status, v_job.next_attempt_at;
        RETURN;
    END IF;

    IF v_run.link_generation <> p_expected_generation OR v_job.link_generation <> p_expected_generation THEN
        RETURN QUERY SELECT false, 'generation_mismatch', v_job.status, v_job.next_attempt_at;
        RETURN;
    END IF;

    IF nullif(btrim(v_run.published_post_url), '') IS NULL THEN
        RETURN QUERY SELECT false, 'run_unlinked', v_job.status, v_job.next_attempt_at;
        RETURN;
    END IF;

    IF (NOT v_job.catch_up) AND p_retryable AND v_job.attempts >= 1 AND v_job.attempts < 5 THEN
        v_delay_sec := v_delays[v_job.attempts];
        v_candidate := v_eff_now + make_interval(secs => v_delay_sec);
        IF v_candidate <= v_job.grace_ends_at THEN
            v_next_status := 'retry';
            v_next_attempt := v_candidate;
        ELSE
            v_next_status := 'failed';
        END IF;
    ELSE
        v_next_status := 'failed';
    END IF;

    v_run_id := COALESCE(p_apify_run_id, v_job.apify_run_id);
    v_cost := COALESCE(p_apify_cost_usd, v_job.apify_cost_usd);

    v_entry := jsonb_build_object(
        'attempt', v_job.attempts,
        'at', v_eff_now,
        'outcome', v_next_status,
        'error_code', p_error_code,
        'retryable', p_retryable
    );
    SELECT COALESCE(jsonb_agg(elem ORDER BY ord), '[]'::jsonb) INTO v_log
    FROM (
        SELECT elem, ord
        FROM jsonb_array_elements(COALESCE(v_job.attempt_log, '[]'::jsonb) || jsonb_build_array(v_entry)) WITH ORDINALITY AS t(elem, ord)
        ORDER BY ord DESC
        LIMIT 10
    ) sub;

    UPDATE public.prediction_checkpoint_jobs
    SET status = v_next_status,
        next_attempt_at = v_next_attempt,
        last_error_code = p_error_code,
        last_error_message = v_err_msg,
        apify_run_id = v_run_id,
        apify_cost_usd = v_cost,
        lease_token = NULL,
        locked_until = NULL,
        attempt_log = v_log,
        updated_at = v_eff_now
    WHERE id = v_job.id;

    RETURN QUERY SELECT true, v_next_status, v_next_status, v_next_attempt;
END;
$$;

CREATE OR REPLACE FUNCTION public.sweep_prediction_checkpoint_jobs(
    p_now TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
    missed_count INTEGER,
    retry_expired_count INTEGER,
    lease_failed_count INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_missed INTEGER := 0;
    v_retry_expired INTEGER := 0;
    v_lease_failed INTEGER := 0;
BEGIN
    UPDATE public.prediction_checkpoint_jobs j
    SET status = 'missed',
        last_error_code = 'missed_window',
        lease_token = NULL,
        locked_until = NULL,
        next_attempt_at = NULL,
        updated_at = CASE WHEN r.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END
    FROM public.prediction_runs r
    WHERE r.id = j.prediction_run_id
      AND j.status = 'pending'
      AND j.attempts = 0
      AND (CASE WHEN r.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END) >= j.late_ends_at;
    GET DIAGNOSTICS v_missed = ROW_COUNT;

    UPDATE public.prediction_checkpoint_jobs j
    SET status = 'failed',
        last_error_code = 'retry_window_expired',
        lease_token = NULL,
        locked_until = NULL,
        next_attempt_at = NULL,
        updated_at = CASE WHEN r.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END
    FROM public.prediction_runs r
    WHERE r.id = j.prediction_run_id
      AND j.status = 'retry'
      AND (CASE WHEN r.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END) > j.grace_ends_at;
    GET DIAGNOSTICS v_retry_expired = ROW_COUNT;

    UPDATE public.prediction_checkpoint_jobs j
    SET status = 'failed',
        last_error_code = 'lease_expired',
        lease_token = NULL,
        locked_until = NULL,
        next_attempt_at = NULL,
        updated_at = CASE WHEN r.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END
    FROM public.prediction_runs r
    WHERE r.id = j.prediction_run_id
      AND j.status = 'running'
      AND j.locked_until IS NOT NULL
      AND j.locked_until <= (CASE WHEN r.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END)
      AND (
          j.catch_up
          OR j.attempts >= 5
          OR (CASE WHEN r.is_test THEN COALESCE(p_now, NOW()) ELSE NOW() END) > j.grace_ends_at
      );
    GET DIAGNOSTICS v_lease_failed = ROW_COUNT;

    RETURN QUERY SELECT v_missed, v_retry_expired, v_lease_failed;
END;
$$;

REVOKE ALL ON FUNCTION public.prediction_runs_guard_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prediction_runs_guard_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.link_prediction_post(UUID, TEXT, TEXT, TIMESTAMPTZ, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unlink_prediction_post(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.seed_prediction_checkpoint_jobs(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_due_prediction_checkpoint(TEXT, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_prediction_checkpoint_job(UUID, UUID, INTEGER, TIMESTAMPTZ, BIGINT, BIGINT, BIGINT, BIGINT, BIGINT, TEXT, NUMERIC, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_prediction_checkpoint_job(UUID, UUID, INTEGER, TEXT, TEXT, BOOLEAN, TEXT, NUMERIC, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sweep_prediction_checkpoint_jobs(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.link_prediction_post(UUID, TEXT, TEXT, TIMESTAMPTZ, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.unlink_prediction_post(UUID, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.seed_prediction_checkpoint_jobs(UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_due_prediction_checkpoint(TEXT, INTEGER, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_prediction_checkpoint_job(UUID, UUID, INTEGER, TIMESTAMPTZ, BIGINT, BIGINT, BIGINT, BIGINT, BIGINT, TEXT, NUMERIC, TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_prediction_checkpoint_job(UUID, UUID, INTEGER, TEXT, TEXT, BOOLEAN, TEXT, NUMERIC, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.sweep_prediction_checkpoint_jobs(TIMESTAMPTZ) TO service_role;

COMMIT;
