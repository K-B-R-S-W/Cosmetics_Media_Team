-- 040_product_intel_snapshots.sql
-- Product Intel: server-side snapshots for the expensive read-only tabs.
--
-- The API still owns every KPI and brand calculation (JavaScript); this table
-- only stores the JSON it computed, keyed by kind, trust mode and the data
-- version it was derived from. A request whose stored data_version differs
-- recomputes and overwrites; a missing or failed write falls back to the live
-- compute, so the page can never break because of a snapshot.
--
-- Additive, Product Intel only, idempotent.

CREATE TABLE IF NOT EXISTS public.product_intel_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind TEXT NOT NULL CHECK (kind IN ('overview', 'brand_presence')),
    trust_mode TEXT NOT NULL DEFAULT 'strict'
        CHECK (trust_mode IN ('strict', 'expanded')),
    data_version TEXT NOT NULL,
    payload JSONB NOT NULL,
    computed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (kind, trust_mode)
);

CREATE INDEX IF NOT EXISTS product_intel_snapshots_version_idx
    ON public.product_intel_snapshots (kind, trust_mode, data_version);

ALTER TABLE public.product_intel_snapshots ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.product_intel_snapshots FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_snapshots TO service_role;
