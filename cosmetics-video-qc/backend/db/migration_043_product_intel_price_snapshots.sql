-- 043_product_intel_price_snapshots.sql
-- Product Intel: the compact Price Comparison snapshot.
--
-- A separate table rather than a third `kind` in product_intel_snapshots,
-- because that table's kind CHECK is part of migration 040 and this change must
-- stay strictly additive. Shape and access rules mirror 040.
--
-- Additive, Product Intel only, idempotent.

CREATE TABLE IF NOT EXISTS public.product_intel_price_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trust_mode TEXT NOT NULL DEFAULT 'strict'
        CHECK (trust_mode IN ('strict', 'expanded')),
    data_version TEXT NOT NULL,
    payload JSONB NOT NULL,
    computed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (trust_mode)
);

CREATE INDEX IF NOT EXISTS product_intel_price_snapshots_version_idx
    ON public.product_intel_price_snapshots (trust_mode, data_version);

ALTER TABLE public.product_intel_price_snapshots ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.product_intel_price_snapshots FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_price_snapshots TO service_role;
