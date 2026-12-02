-- 053_product_intel_brightdata_budget.sql
-- Product Intel: persistent monthly credit budget for the optional Bright Data
-- Shopify-feed fallback (PRODUCT_INTEL_BRIGHTDATA_*).
--
-- WHAT THIS ADDS
--   product_intel_brightdata_usage      one row per UTC month ('YYYY-MM')
--   product_intel_brightdata_requests   one audit row per attempted request
--   reserve_product_intel_brightdata_credit(month, ceiling)
--   record_product_intel_brightdata_failure(month)
--
-- WHY THE RESERVE IS A FUNCTION
--   The ceiling must hold when two workers reserve at the same instant. A
--   read-then-write in Python lets both see the same "used" count and both
--   proceed. Here the INSERT ... ON CONFLICT DO NOTHING claims the month row,
--   and the conditional UPDATE that follows takes that row's lock, so the loser
--   re-evaluates "credits_reserved + 1 <= ceiling" after the winner commits and
--   is refused with the true used count.
--
-- ADDITIVE ONLY, Product Intel only, idempotent. No existing table, column,
-- index, policy or row is altered, and no other feature reads these objects.

CREATE TABLE IF NOT EXISTS public.product_intel_brightdata_usage (
    month_key TEXT PRIMARY KEY CHECK (month_key ~ '^[0-9]{4}-[0-9]{2}$'),
    -- One credit per ATTEMPTED request, before it is sent: failures and
    -- unusable answers are charged too, because the provider bills them.
    credits_reserved INTEGER NOT NULL DEFAULT 0 CHECK (credits_reserved >= 0),
    requests INTEGER NOT NULL DEFAULT 0 CHECK (requests >= 0),
    failures INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.product_intel_brightdata_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    month_key TEXT NOT NULL,
    -- SET NULL, not CASCADE: the audit row is the record of a credit spent and
    -- must outlive a deleted store or scan.
    store_id UUID REFERENCES public.product_intel_stores(id) ON DELETE SET NULL,
    scan_id UUID REFERENCES public.product_intel_scans(id) ON DELETE SET NULL,
    page INTEGER NOT NULL CHECK (page >= 1),
    outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'failed')),
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The per-store marker read: "has this store used the fallback recently?".
-- (store_id, created_at DESC) answers it without scanning the month.
CREATE INDEX IF NOT EXISTS product_intel_brightdata_requests_month_idx
    ON public.product_intel_brightdata_requests (month_key, created_at DESC);
CREATE INDEX IF NOT EXISTS product_intel_brightdata_requests_store_idx
    ON public.product_intel_brightdata_requests (store_id, created_at DESC);

ALTER TABLE public.product_intel_brightdata_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_intel_brightdata_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.product_intel_brightdata_usage FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.product_intel_brightdata_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_brightdata_usage TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_brightdata_requests TO service_role;

CREATE OR REPLACE FUNCTION public.reserve_product_intel_brightdata_credit(
    p_month_key TEXT,
    p_ceiling INTEGER
)
RETURNS TABLE (allowed BOOLEAN, used INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_inserted INTEGER := 0;
    v_updated INTEGER := 0;
    v_used INTEGER := 0;
BEGIN
    -- A ceiling below one credit can never allow an attempt. Read the row so the
    -- caller still learns how much was already spent this month.
    IF p_ceiling IS NULL OR p_ceiling < 1 THEN
        SELECT u.credits_reserved INTO v_used
          FROM public.product_intel_brightdata_usage u
         WHERE u.month_key = p_month_key;
        RETURN QUERY SELECT FALSE, COALESCE(v_used, 0);
        RETURN;
    END IF;

    INSERT INTO public.product_intel_brightdata_usage (month_key, credits_reserved, requests)
    VALUES (p_month_key, 1, 1)
    ON CONFLICT (month_key) DO NOTHING;
    GET DIAGNOSTICS v_inserted = ROW_COUNT;

    IF v_inserted = 0 THEN
        -- The month row already exists. The predicate and the increment are one
        -- statement, so the row lock serialises two concurrent reservations.
        UPDATE public.product_intel_brightdata_usage
           SET credits_reserved = credits_reserved + 1,
               requests = requests + 1,
               updated_at = now()
         WHERE month_key = p_month_key
           AND credits_reserved + 1 <= p_ceiling;
        GET DIAGNOSTICS v_updated = ROW_COUNT;
    END IF;

    SELECT u.credits_reserved INTO v_used
      FROM public.product_intel_brightdata_usage u
     WHERE u.month_key = p_month_key;

    RETURN QUERY SELECT (v_inserted = 1 OR v_updated = 1), COALESCE(v_used, 0);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_product_intel_brightdata_failure(p_month_key TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    -- Telemetry only: the credit is already reserved, this counts how many of
    -- them bought nothing usable.
    UPDATE public.product_intel_brightdata_usage
       SET failures = failures + 1,
           updated_at = now()
     WHERE month_key = p_month_key;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_product_intel_brightdata_credit(TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_product_intel_brightdata_failure(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_product_intel_brightdata_credit(TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_product_intel_brightdata_failure(TEXT) TO service_role;
