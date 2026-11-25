-- 034_product_intel_catalog.sql
-- Product Intel (RUN 17): current-state catalogue and competitor offers.
--
-- Current state only: one row per own product/variant and one row per
-- competitor offer. Change history lives in 035; no full snapshot per scan.
--
-- Additive and idempotent. Safe to re-run.

CREATE TABLE IF NOT EXISTS public.product_intel_own_products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.product_intel_stores(id),
    external_product_id TEXT NOT NULL,
    handle TEXT,
    title TEXT NOT NULL,
    vendor TEXT,
    brand_key TEXT,
    product_type TEXT,
    source_url TEXT NOT NULL,
    image_source_url TEXT,
    first_seen_scan_id UUID REFERENCES public.product_intel_scans(id),
    last_seen_scan_id UUID REFERENCES public.product_intel_scans(id),
    last_observed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (store_id, external_product_id)
);

CREATE TABLE IF NOT EXISTS public.product_intel_own_variants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    own_product_id UUID NOT NULL REFERENCES public.product_intel_own_products(id) ON DELETE CASCADE,
    external_variant_id TEXT NOT NULL,
    sku TEXT,
    barcode TEXT,
    gtin TEXT,
    manufacturer_code TEXT,
    brand_key TEXT,
    title TEXT,
    options JSONB NOT NULL DEFAULT '{}'::jsonb,
    size_text TEXT,
    size_value NUMERIC(12, 3),
    size_unit TEXT CHECK (size_unit IN ('ml', 'l', 'g', 'kg', 'count')),
    country_edition TEXT,
    regular_price_text TEXT,
    sale_price_text TEXT,
    currency TEXT NOT NULL DEFAULT 'LKR',
    price_lkr NUMERIC(12, 2),
    compare_at_lkr NUMERIC(12, 2),
    effective_price_lkr NUMERIC(12, 2),
    stock_state TEXT NOT NULL DEFAULT 'unknown'
        CHECK (stock_state IN ('in_stock', 'out_of_stock', 'unknown')),
    stock_source TEXT,
    source_url TEXT NOT NULL,
    extraction_route TEXT,
    scan_id UUID REFERENCES public.product_intel_scans(id),
    scan_scope TEXT,
    observed_at TIMESTAMPTZ,
    manual_exclusion_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (own_product_id, external_variant_id)
);

CREATE TABLE IF NOT EXISTS public.product_intel_offers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.product_intel_stores(id),
    external_product_id TEXT NOT NULL,
    external_variant_id TEXT,
    variant_key TEXT NOT NULL DEFAULT '',
    handle TEXT,
    title TEXT NOT NULL,
    brand_key TEXT,
    brand_raw TEXT,
    product_type TEXT,
    barcode_raw TEXT,
    gtin TEXT,
    manufacturer_code TEXT,
    variant_text TEXT,
    size_text TEXT,
    size_value NUMERIC(12, 3),
    size_unit TEXT CHECK (size_unit IN ('ml', 'l', 'g', 'kg', 'count')),
    country_edition TEXT,
    source_url TEXT NOT NULL,
    extraction_route TEXT NOT NULL,
    scan_id UUID REFERENCES public.product_intel_scans(id),
    scan_scope TEXT,
    stock_state TEXT NOT NULL DEFAULT 'unknown'
        CHECK (stock_state IN ('in_stock', 'out_of_stock', 'unknown')),
    stock_source TEXT,
    regular_price_text TEXT,
    sale_price_text TEXT,
    original_price_text TEXT,
    currency TEXT NOT NULL DEFAULT 'LKR',
    price_lkr NUMERIC(12, 2),
    compare_at_lkr NUMERIC(12, 2),
    effective_price_lkr NUMERIC(12, 2),
    observed_at TIMESTAMPTZ,
    first_seen_scan_id UUID REFERENCES public.product_intel_scans(id),
    last_seen_scan_id UUID REFERENCES public.product_intel_scans(id),
    missing_full_scans INTEGER NOT NULL DEFAULT 0,
    first_missing_scan_id UUID REFERENCES public.product_intel_scans(id),
    removed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (store_id, external_product_id, variant_key)
);

CREATE TABLE IF NOT EXISTS public.product_intel_thumbnails (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    own_product_id UUID REFERENCES public.product_intel_own_products(id) ON DELETE CASCADE,
    offer_id UUID REFERENCES public.product_intel_offers(id) ON DELETE CASCADE,
    storage_key TEXT NOT NULL,
    content_type TEXT NOT NULL DEFAULT 'image/webp',
    width INTEGER,
    height INTEGER,
    bytes INTEGER,
    source_url TEXT,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((own_product_id IS NOT NULL) <> (offer_id IS NOT NULL)),
    UNIQUE (own_product_id),
    UNIQUE (offer_id)
);

CREATE INDEX IF NOT EXISTS product_intel_offers_store_brand_idx
    ON public.product_intel_offers (store_id, brand_key);

CREATE INDEX IF NOT EXISTS product_intel_offers_store_price_idx
    ON public.product_intel_offers (store_id, effective_price_lkr);

CREATE INDEX IF NOT EXISTS product_intel_offers_available_price_idx
    ON public.product_intel_offers (store_id, effective_price_lkr)
    WHERE stock_state = 'in_stock' AND currency = 'LKR';

CREATE INDEX IF NOT EXISTS product_intel_offers_gtin_idx
    ON public.product_intel_offers (gtin) WHERE gtin IS NOT NULL;

CREATE INDEX IF NOT EXISTS product_intel_offers_observed_idx
    ON public.product_intel_offers (store_id, observed_at DESC);

CREATE INDEX IF NOT EXISTS product_intel_own_variants_brand_idx
    ON public.product_intel_own_variants (brand_key);

CREATE INDEX IF NOT EXISTS product_intel_own_variants_price_idx
    ON public.product_intel_own_variants (effective_price_lkr);

ALTER TABLE public.product_intel_own_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_intel_own_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_intel_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_intel_thumbnails ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.product_intel_own_products FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.product_intel_own_variants FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.product_intel_offers FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.product_intel_thumbnails FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_own_products TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_own_variants TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_offers TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_thumbnails TO service_role;
