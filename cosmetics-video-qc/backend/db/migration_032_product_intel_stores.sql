-- 032_product_intel_stores.sql
-- Product Intel (RUN 17): the webstore registry.
--
-- Deliberately separate from public.competitors: competitors is a social-account
-- table (one row per platform handle), while Product Intel needs one row per
-- webstore. This migration only CREATES a new table and seeds it; it does not
-- read/write/alter competitors, settings or any existing table.
--
-- The seed is a snapshot of the 16 approved competitor domains plus our own
-- store. The values come from competitors.website_domain (read-only evidence)
-- and the v4 run; production Settings rows are not modified.
--
-- Additive and idempotent. Safe to re-run.

CREATE TABLE IF NOT EXISTS public.product_intel_stores (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    domain TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    is_own BOOLEAN NOT NULL DEFAULT false,
    platform TEXT NOT NULL CHECK (platform IN ('shopify', 'woocommerce', 'custom')),
    extraction_route TEXT NOT NULL,
    base_url TEXT NOT NULL,
    feed_origin TEXT,
    brand_source TEXT NOT NULL DEFAULT 'unknown'
        CHECK (brand_source IN (
            'vendor', 'brand_taxonomy', 'title_derived',
            'category_derived', 'jsonld_brand', 'unknown'
        )),
    barcode_source TEXT NOT NULL DEFAULT 'none'
        CHECK (barcode_source IN ('feed', 'js', 'none')),
    stock_source TEXT NOT NULL DEFAULT 'unknown'
        CHECK (stock_source IN ('feed', 'country_lk_feed', 'js', 'page', 'jsonld', 'unknown')),
    default_scope TEXT NOT NULL DEFAULT 'full_catalogue'
        CHECK (default_scope IN ('full_catalogue', 'brand_scoped', 'tracked')),
    brand_scope_available BOOLEAN NOT NULL DEFAULT false,
    background_job BOOLEAN NOT NULL DEFAULT false,
    is_enabled BOOLEAN NOT NULL DEFAULT true,
    apify_fallback_enabled BOOLEAN NOT NULL DEFAULT false,
    politeness JSONB NOT NULL DEFAULT '{"requests_per_second": 1, "robots": true}'::jsonb,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.product_intel_stores IS
    'Product Intel webstore registry (RUN 17). One row per domain; never a social-account row.';

INSERT INTO public.product_intel_stores
    (domain, display_name, is_own, platform, extraction_route, base_url, feed_origin,
     brand_source, barcode_source, stock_source, default_scope,
     brand_scope_available, background_job, notes)
VALUES
    ('cosmetics.lk', 'Cosmetics.lk', true, 'shopify', 'shopify_feed_country_lk',
     'https://u71ajc-11.myshopify.com', 'https://u71ajc-11.myshopify.com',
     'vendor', 'js', 'country_lk_feed', 'full_catalogue', false, false,
     'Our own store. The custom domain returned 403; read the myshopify origin with country=LK.'),
    ('angelsbeauty.lk', 'Angel Beauty', false, 'shopify', 'shopify_feed',
     'https://angelsbeauty.lk', 'https://angelsbeauty.lk',
     'title_derived', 'none', 'feed', 'full_catalogue', false, false,
     'The vendor field equals the store name; brand must be derived.'),
    ('beautyharbour.lk', 'Beauty Harbour', false, 'custom', 'custom_jsonld',
     'https://beautyharbour.lk', NULL,
     'jsonld_brand', 'none', 'jsonld', 'full_catalogue', false, true,
     'Full sitemap JSON-LD pass; slow store, runs in the background.'),
    ('blushme.lk', 'Blushme', false, 'shopify', 'shopify_feed',
     'https://blushme.lk', 'https://blushme.lk',
     'vendor', 'none', 'feed', 'full_catalogue', false, false, NULL),
    ('essentials.lk', 'Essentials', false, 'shopify', 'shopify_feed',
     'https://essentials.lk', 'https://essentials.lk',
     'vendor', 'feed', 'feed', 'full_catalogue', false, false,
     'Publishes GTINs in the feed.'),
    ('glowskinlk.com', 'Glow Skin', false, 'woocommerce', 'woo_store_api',
     'https://glowskinlk.com', NULL,
     'brand_taxonomy', 'none', 'feed', 'full_catalogue', false, false, NULL),
    ('hibeauty.lk', 'Hi Beauty', false, 'custom', 'custom_visible_price',
     'https://hibeauty.lk', NULL,
     'title_derived', 'none', 'page', 'full_catalogue', false, false,
     'Visible price fallback; the smallest catalogue.'),
    ('janet.lk', 'Janet', false, 'shopify', 'shopify_feed',
     'https://janet.lk', 'https://janet.lk',
     'title_derived', 'none', 'feed', 'full_catalogue', false, false,
     'The vendor field equals the store name; brand must be derived.'),
    ('kikibeauty.lk', 'Kiki Beauty', false, 'woocommerce', 'woo_store_api',
     'https://kikibeauty.lk', NULL,
     'brand_taxonomy', 'none', 'feed', 'full_catalogue', false, false, NULL),
    ('libertystore.lk', 'Liberty Store', false, 'shopify', 'shopify_feed',
     'https://libertystore.lk', 'https://libertystore.lk',
     'vendor', 'feed', 'feed', 'full_catalogue', false, false,
     'Publishes GTINs in the feed.'),
    ('luxessebeauty.lk', 'Luxesse Beauty', false, 'shopify', 'shopify_feed',
     'https://luxessebeauty.lk', 'https://luxessebeauty.lk',
     'title_derived', 'none', 'feed', 'full_catalogue', false, false,
     'The vendor field equals the store name; brand must be derived.'),
    ('naturalcosmeticslk.com', 'Natural Cosmetics', false, 'shopify', 'shopify_feed',
     'https://naturalcosmeticslk.com', 'https://naturalcosmeticslk.com',
     'title_derived', 'none', 'feed', 'full_catalogue', false, false,
     'The vendor field equals the store name; brand must be derived.'),
    ('orionxoxo.lk', 'Orion XO', false, 'shopify', 'shopify_feed',
     'https://orionxoxo.lk', 'https://orionxoxo.lk',
     'vendor', 'js', 'feed', 'full_catalogue', false, false,
     'A per-product .js read may enrich barcodes.'),
    ('realcosmetics.lk', 'Real Cosmetics', false, 'woocommerce', 'woo_store_api',
     'https://realcosmetics.lk', NULL,
     'brand_taxonomy', 'feed', 'feed', 'full_catalogue', false, false,
     'Publishes GTINs in the feed; variable products need per-product reads.'),
    ('runrabbit.lk', 'Run Rabbit', false, 'shopify', 'shopify_feed',
     'https://runrabbit.lk', 'https://runrabbit.lk',
     'vendor', 'js', 'feed', 'full_catalogue', false, false,
     'A per-product .js read may enrich barcodes.'),
    ('lk.spaceylon.com', 'Spa Ceylon', false, 'shopify', 'shopify_feed',
     'https://lk.spaceylon.com', 'https://lk.spaceylon.com',
     'vendor', 'none', 'feed', 'full_catalogue', false, false,
     'Spa Ceylon storefront; the alternate spaceylon.com host is not a separate store.'),
    ('watsans.lk', 'Watsons', false, 'custom', 'custom_jsonld',
     'https://watsans.lk', NULL,
     'jsonld_brand', 'none', 'jsonld', 'brand_scoped', true, true,
     'Our-brands-only pass is the default; all-brands is the full-catalogue option.')
ON CONFLICT (domain) DO NOTHING;

ALTER TABLE public.product_intel_stores ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.product_intel_stores FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_stores TO service_role;
