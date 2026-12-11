-- 062_product_intel_checks.sql
-- Product Intel: "Check price" for ONE of our products.
--
-- A check is not a scan. It gets its own table so it can never appear in scan
-- history, coverage or store health. Price/stock events it observes are written
-- to the existing change log with no scan_id and a check_id instead.
--
-- Additive and idempotent. Safe to re-run.

CREATE TABLE IF NOT EXISTS public.product_intel_checks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    own_product_id UUID NOT NULL
        REFERENCES public.product_intel_own_products(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'complete', 'partial', 'failed')),
    requested_by UUID,
    worker_id TEXT,
    -- One entry per target: {key, store_id, offer_id, status, price, ...}.
    stores JSONB NOT NULL DEFAULT '[]'::jsonb,
    changed BOOLEAN NOT NULL DEFAULT false,
    error_message TEXT,
    heartbeat_at TIMESTAMPTZ,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One active check per product: a double click returns the first one.
CREATE UNIQUE INDEX IF NOT EXISTS uq_product_intel_checks_active_product
    ON public.product_intel_checks (own_product_id)
    WHERE status IN ('queued', 'running');

CREATE INDEX IF NOT EXISTS product_intel_checks_claim_idx
    ON public.product_intel_checks (status, created_at, id);

CREATE INDEX IF NOT EXISTS product_intel_checks_product_idx
    ON public.product_intel_checks (own_product_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.claim_next_product_intel_check(p_worker_id TEXT)
RETURNS SETOF public.product_intel_checks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    v_id UUID;
BEGIN
    IF EXISTS (
        SELECT 1 FROM public.settings
        WHERE key = '__system_deploy_paused'
          AND (value = 'true'::jsonb OR value->>'paused' = 'true')
    ) THEN
        RETURN;
    END IF;

    SELECT c.id INTO v_id
    FROM public.product_intel_checks c
    WHERE c.status = 'queued'
    ORDER BY c.created_at ASC, c.id ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF v_id IS NOT NULL THEN
        RETURN QUERY
        UPDATE public.product_intel_checks
        SET status = 'running', worker_id = p_worker_id,
            started_at = now(), heartbeat_at = now()
        WHERE id = v_id AND status = 'queued'
        RETURNING *;
    END IF;
END
$function$;

REVOKE ALL ON FUNCTION public.claim_next_product_intel_check(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_next_product_intel_check(TEXT) TO service_role;

ALTER TABLE public.product_intel_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.product_intel_checks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_checks TO service_role;

-- A check observes price and stock changes outside any scan.
ALTER TABLE public.product_intel_events
    ALTER COLUMN scan_id DROP NOT NULL;

ALTER TABLE public.product_intel_events
    ADD COLUMN IF NOT EXISTS check_id UUID
    REFERENCES public.product_intel_checks(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_intel_events_check_once
    ON public.product_intel_events
    (check_id, event_type, entity_type, COALESCE(offer_id, own_variant_id))
    WHERE check_id IS NOT NULL;
