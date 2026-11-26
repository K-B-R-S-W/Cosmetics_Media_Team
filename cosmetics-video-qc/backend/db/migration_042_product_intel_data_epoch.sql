-- 042_product_intel_data_epoch.sql
-- Product Intel: a single, monotonic epoch that every writer bumps.
--
-- data_version hashes the newest timestamp in the five KPI input tables, so a
-- DELETE changes nothing and a snapshot could stay stale after a cleanup. The
-- epoch is a one-row counter that maintenance scripts, the worker (at the end
-- of any scan) and review mutations increment; the hash includes it, so any
-- write that does not touch a timestamp is still visible.
--
-- Additive, Product Intel only, idempotent.

CREATE TABLE IF NOT EXISTS public.product_intel_data_epoch (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    epoch BIGINT NOT NULL DEFAULT 1,
    reason TEXT,
    bumped_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.product_intel_data_epoch (id, epoch, reason)
VALUES (1, 1, 'initial')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.product_intel_data_epoch ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.product_intel_data_epoch FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_data_epoch TO service_role;
