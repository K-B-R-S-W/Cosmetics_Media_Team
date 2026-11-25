-- 033_product_intel_scans.sql
-- Product Intel (RUN 17): scan identity, per-store results and the separate queue.
--
-- This migration is additive only. It does not alter public.scraper_runs, its
-- run_type values, its status values, its claim function or the existing worker.
-- Product Intel work lives in its own queue table and is claimed by its own
-- SECURITY DEFINER function, so the existing claim_next_scraper_run can never
-- see a Product Intel row.
--
-- Additive and idempotent. Safe to re-run.

CREATE TABLE IF NOT EXISTS public.product_intel_scans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    mode TEXT NOT NULL CHECK (mode IN ('full_catalogue', 'tracked')),
    scope TEXT NOT NULL CHECK (scope IN ('full_catalogue', 'brand_scoped', 'tracked')),
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'complete', 'partial', 'failed', 'stopped')),
    requested_store_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    triggered_by UUID,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    stop_requested_at TIMESTAMPTZ,
    stop_requested_by UUID,
    cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
    apify_enabled BOOLEAN NOT NULL DEFAULT false,
    apify_cap_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.product_intel_store_scans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scan_id UUID NOT NULL REFERENCES public.product_intel_scans(id) ON DELETE CASCADE,
    store_id UUID NOT NULL REFERENCES public.product_intel_stores(id),
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('not_checked', 'queued', 'running', 'complete', 'partial', 'blocked', 'failed')),
    scope TEXT NOT NULL CHECK (scope IN ('full_catalogue', 'brand_scoped', 'tracked')),
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    pages_attempted INTEGER NOT NULL DEFAULT 0,
    pages_read INTEGER NOT NULL DEFAULT 0,
    records_read INTEGER NOT NULL DEFAULT 0,
    expected_records INTEGER,
    price_parse_rate NUMERIC(5, 2),
    duration_sec INTEGER,
    request_count INTEGER NOT NULL DEFAULT 0,
    cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
    http_status INTEGER,
    error_class TEXT,
    errors JSONB NOT NULL DEFAULT '[]'::jsonb,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (scan_id, store_id)
);

CREATE TABLE IF NOT EXISTS public.product_intel_scan_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scan_id UUID NOT NULL REFERENCES public.product_intel_scans(id) ON DELETE CASCADE,
    store_id UUID NOT NULL REFERENCES public.product_intel_stores(id),
    mode TEXT NOT NULL CHECK (mode IN ('full_catalogue', 'tracked')),
    scope TEXT NOT NULL CHECK (scope IN ('full_catalogue', 'brand_scoped', 'tracked')),
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'complete', 'partial', 'blocked', 'failed', 'stopped')),
    worker_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    cancel_requested BOOLEAN NOT NULL DEFAULT false,
    soft_deadline_sec INTEGER,
    hard_deadline_sec INTEGER,
    heartbeat_at TIMESTAMPTZ,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    error_class TEXT,
    error_message TEXT,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (scan_id, store_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_intel_scan_jobs_active_store
    ON public.product_intel_scan_jobs (store_id)
    WHERE status IN ('queued', 'running');

CREATE INDEX IF NOT EXISTS product_intel_scan_jobs_claim_idx
    ON public.product_intel_scan_jobs (status, created_at, id);

CREATE INDEX IF NOT EXISTS product_intel_store_scans_store_time_idx
    ON public.product_intel_store_scans (store_id, finished_at DESC);

CREATE INDEX IF NOT EXISTS product_intel_store_scans_scan_idx
    ON public.product_intel_store_scans (scan_id, status);

-- The Product Intel worker's own claim function. The existing worker's
-- claim_next_scraper_run is untouched and cannot see these rows.
CREATE OR REPLACE FUNCTION public.claim_next_product_intel_job(p_worker_id TEXT)
RETURNS SETOF public.product_intel_scan_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    v_job public.product_intel_scan_jobs;
BEGIN
    IF EXISTS (
        SELECT 1 FROM public.settings
        WHERE key = '__system_deploy_paused'
          AND (value = 'true'::jsonb OR value->>'paused' = 'true')
    ) THEN
        RETURN;
    END IF;

    SELECT * INTO v_job
    FROM public.product_intel_scan_jobs j
    WHERE j.status = 'queued'
      AND j.cancel_requested = false
      AND NOT EXISTS (
          SELECT 1 FROM public.product_intel_scans s
          WHERE s.id = j.scan_id AND s.stop_requested_at IS NOT NULL
      )
    ORDER BY j.created_at ASC, j.id ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF FOUND THEN
        RETURN QUERY
        UPDATE public.product_intel_scan_jobs
        SET status = 'running', worker_id = p_worker_id,
            started_at = COALESCE(started_at, now())
        WHERE id = v_job.id AND status = 'queued'
        RETURNING *;
    END IF;
END
$function$;

REVOKE ALL ON FUNCTION public.claim_next_product_intel_job(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_next_product_intel_job(TEXT) TO service_role;

ALTER TABLE public.product_intel_scans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_intel_store_scans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_intel_scan_jobs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.product_intel_scans FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.product_intel_store_scans FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.product_intel_scan_jobs FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_scans TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_store_scans TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_scan_jobs TO service_role;
