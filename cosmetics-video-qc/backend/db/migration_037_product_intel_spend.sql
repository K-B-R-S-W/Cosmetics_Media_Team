-- 037_product_intel_spend.sql
-- Product Intel (RUN 17): the paid-fallback spend ledger.
--
-- Apify remains a per-store opt-in fallback, default off, with a hard cap of
-- US$0 in v1. The ledger is written before a paid call; the service refuses to
-- start the call when the cap would be exceeded. No paid call is made in the
-- initial phases.
--
-- Additive and idempotent. Safe to re-run.

CREATE TABLE IF NOT EXISTS public.product_intel_spend_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scan_id UUID REFERENCES public.product_intel_scans(id) ON DELETE SET NULL,
    store_id UUID REFERENCES public.product_intel_stores(id) ON DELETE SET NULL,
    workload TEXT NOT NULL DEFAULT 'product_intel',
    actor_id TEXT,
    apify_run_id TEXT,
    estimated_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
    actual_usd NUMERIC(12, 6),
    status TEXT NOT NULL CHECK (status IN ('refused', 'started', 'completed', 'failed')),
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS product_intel_spend_ledger_created_idx
    ON public.product_intel_spend_ledger (created_at DESC);

CREATE INDEX IF NOT EXISTS product_intel_spend_ledger_scan_idx
    ON public.product_intel_spend_ledger (scan_id, created_at DESC);

ALTER TABLE public.product_intel_spend_ledger ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.product_intel_spend_ledger FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_spend_ledger TO service_role;
