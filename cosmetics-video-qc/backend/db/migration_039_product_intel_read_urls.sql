-- 039_product_intel_read_urls.sql
-- Product Intel: remember which sitemap URLs a custom-store scan actually read.
--
-- A custom store (watsans.lk) has 172 product URLs that return 200 with no
-- product. Counting stored offers alone therefore cannot prove coverage, and a
-- "fetch missing pages" repair kept retrying them. This table records a read
-- URL with no product so coverage and repairs are exact.
--
-- Additive, Product Intel only, idempotent.

CREATE TABLE IF NOT EXISTS public.product_intel_read_urls (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.product_intel_stores(id) ON DELETE CASCADE,
    source_url TEXT NOT NULL,
    scan_id UUID REFERENCES public.product_intel_scans(id) ON DELETE SET NULL,
    scan_scope TEXT,
    outcome TEXT NOT NULL DEFAULT 'no_product'
        CHECK (outcome IN ('no_product', 'unparseable', 'empty')),
    observed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (store_id, source_url)
);

CREATE INDEX IF NOT EXISTS product_intel_read_urls_store_idx
    ON public.product_intel_read_urls (store_id, source_url);

ALTER TABLE public.product_intel_read_urls ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.product_intel_read_urls FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_read_urls TO service_role;
