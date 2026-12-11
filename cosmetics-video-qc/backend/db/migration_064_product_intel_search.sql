-- 064_product_intel_search.sql
-- Product Intel: "Search stores" for ONE of our products.
--
-- Search results are suggestions only. They live in their own table so that no
-- scan can accept or reject them. An offer and a match are written only when a
-- person decides one.
--
-- Additive and idempotent. Safe to re-run.

CREATE TABLE IF NOT EXISTS public.product_intel_searches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    own_product_id UUID NOT NULL
        REFERENCES public.product_intel_own_products(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'complete', 'partial', 'failed')),
    requested_by UUID,
    worker_id TEXT,
    -- One entry per competitor store: {store_id, domain, status, message, found}.
    stores JSONB NOT NULL DEFAULT '[]'::jsonb,
    credits_used INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    heartbeat_at TIMESTAMPTZ,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_intel_searches_active_product
    ON public.product_intel_searches (own_product_id)
    WHERE status IN ('queued', 'running');

CREATE INDEX IF NOT EXISTS product_intel_searches_claim_idx
    ON public.product_intel_searches (status, created_at, id);

CREATE TABLE IF NOT EXISTS public.product_intel_suggestions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    search_id UUID REFERENCES public.product_intel_searches(id) ON DELETE SET NULL,
    own_product_id UUID NOT NULL
        REFERENCES public.product_intel_own_products(id) ON DELETE CASCADE,
    own_variant_id UUID NOT NULL
        REFERENCES public.product_intel_own_variants(id) ON DELETE CASCADE,
    store_id UUID NOT NULL REFERENCES public.product_intel_stores(id),
    external_product_id TEXT NOT NULL,
    variant_key TEXT NOT NULL DEFAULT '',
    -- The offer row exactly as a scan of that store would write it.
    offer JSONB NOT NULL,
    -- The pair as the matcher sees it: evidence, hash, confidence, reason.
    pair JSONB NOT NULL,
    score NUMERIC(6, 4),
    flags JSONB NOT NULL DEFAULT '[]'::jsonb,
    status TEXT NOT NULL DEFAULT 'suggested'
        CHECK (status IN ('suggested', 'accepted', 'rejected')),
    match_id UUID REFERENCES public.product_intel_matches(id) ON DELETE SET NULL,
    decided_by UUID,
    decided_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (own_variant_id, store_id, external_product_id, variant_key)
);

CREATE INDEX IF NOT EXISTS product_intel_suggestions_product_idx
    ON public.product_intel_suggestions (own_product_id, status);

CREATE OR REPLACE FUNCTION public.claim_next_product_intel_search(p_worker_id TEXT)
RETURNS SETOF public.product_intel_searches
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

    SELECT s.id INTO v_id
    FROM public.product_intel_searches s
    WHERE s.status = 'queued'
    ORDER BY s.created_at ASC, s.id ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF v_id IS NOT NULL THEN
        RETURN QUERY
        UPDATE public.product_intel_searches
        SET status = 'running', worker_id = p_worker_id,
            started_at = now(), heartbeat_at = now()
        WHERE id = v_id AND status = 'queued'
        RETURNING *;
    END IF;
END
$function$;

REVOKE ALL ON FUNCTION public.claim_next_product_intel_search(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_next_product_intel_search(TEXT) TO service_role;

ALTER TABLE public.product_intel_searches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.product_intel_searches FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_searches TO service_role;

ALTER TABLE public.product_intel_suggestions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.product_intel_suggestions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_suggestions TO service_role;
