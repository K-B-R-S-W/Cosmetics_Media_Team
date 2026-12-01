-- 051_product_intel_host_cooldowns.sql
-- Product Intel: a persistent per-hostname HTTP 429 cooldown.
--
-- WHY
--   The 429 handling in product_intel/polite_http.py lived entirely in the
--   worker's memory. A production scan of our own Shopify store was told
--   "Retry-After: 60" and was then stopped by hand; nothing about that window
--   survived the job, so the NEXT scan (or the same scan on a restarted Fly
--   Machine) could start requesting the same hostname immediately and collect a
--   fresh 429.
--
--   This table makes the window outlive the process. It is keyed by normalized
--   hostname only, so one store's cooldown never delays an unrelated website,
--   and it is shared by every worker and every scan.
--
--   The cooldown is written BEFORE the worker sleeps on it and is never erased
--   by a stop request, a cancelled scan or a worker restart. Only the clock
--   expires it.
--
-- EXTEND-ONLY
--   set_product_intel_host_cooldown only writes when the proposed instant is
--   later than the stored one, so a short Retry-After from one worker can never
--   shorten a longer window another worker just recorded. That rule is the
--   ON CONFLICT ... WHERE clause below, which also keeps the write atomic
--   without a read-modify-write round trip.
--
-- STRICTLY ADDITIVE, Product Intel only, idempotent. No existing table, column,
-- index, policy or row is altered, and no other feature reads this table.

CREATE TABLE IF NOT EXISTS public.product_intel_host_cooldowns (
    host TEXT PRIMARY KEY,
    cooldown_until TIMESTAMPTZ NOT NULL,
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A cooldown that has expired is dead weight; this index keeps the "is this
-- host still cooling down" read a single cheap lookup and lets a future cleanup
-- find expired rows without a sequential scan.
CREATE INDEX IF NOT EXISTS product_intel_host_cooldowns_until_idx
    ON public.product_intel_host_cooldowns (cooldown_until);

-- The one write path. Returns the effective cooldown end: the later of the
-- stored instant and the proposed one, so the caller can log what actually
-- applies even when its own value was the shorter of the two.
CREATE OR REPLACE FUNCTION public.set_product_intel_host_cooldown(
    p_host TEXT,
    p_until TIMESTAMPTZ,
    p_reason TEXT DEFAULT NULL
)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    v_host TEXT := lower(btrim(coalesce(p_host, '')));
    v_until TIMESTAMPTZ;
BEGIN
    IF v_host = '' OR p_until IS NULL THEN
        RETURN NULL;
    END IF;

    -- The alias is what the ON CONFLICT WHERE clause reads the EXISTING row
    -- through; EXCLUDED is the row being proposed. RETURNING must stay
    -- unqualified: it yields the post-update row, and referencing the INSERT
    -- alias there is invalid.
    INSERT INTO public.product_intel_host_cooldowns AS existing (host, cooldown_until, reason)
    VALUES (v_host, p_until, p_reason)
    ON CONFLICT (host) DO UPDATE
        SET cooldown_until = EXCLUDED.cooldown_until,
            reason = EXCLUDED.reason,
            updated_at = now()
        WHERE existing.cooldown_until < EXCLUDED.cooldown_until
    RETURNING cooldown_until INTO v_until;

    -- No row returned means the stored window was already the later one (the
    -- WHERE above skipped the update). Report that instead of NULL.
    IF v_until IS NULL THEN
        SELECT cooldown_until INTO v_until
        FROM public.product_intel_host_cooldowns
        WHERE host = v_host;
    END IF;

    RETURN v_until;
END
$function$;

REVOKE ALL ON FUNCTION public.set_product_intel_host_cooldown(TEXT, TIMESTAMPTZ, TEXT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_product_intel_host_cooldown(TEXT, TIMESTAMPTZ, TEXT)
    TO service_role;

ALTER TABLE public.product_intel_host_cooldowns ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.product_intel_host_cooldowns FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_host_cooldowns TO service_role;
