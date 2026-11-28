-- CHECKPOINT 11C / 1.7: store the product image URL the extractors already read.
--
-- WHY THIS EXISTS
--   The Shopify and WooCommerce extractors have produced ``image_url`` since
--   they were written, and ``_offer_db_record`` simply never copied it into the
--   row, so 0 of 16,539 offers carried an image. The basename ``image_url``
--   matches the extractor field, so the mapping is direct.
--
-- WHAT THE SERVER DOES NOT DO
--   It stores the URL string and nothing else. No image is fetched, downloaded,
--   resized, cached or proxied by the server, and no extra request is made to
--   any store. The browser loads the URL directly, and only for rows on screen.
--
-- Additive only: two nullable columns, no default, no backfill of existing rows
-- (their URL was never captured), no constraint change, no update, no delete.
-- Re-running is a no-op.

ALTER TABLE public.product_intel_offers
    ADD COLUMN IF NOT EXISTS image_url TEXT;

ALTER TABLE public.product_intel_own_variants
    ADD COLUMN IF NOT EXISTS image_url TEXT;

COMMENT ON COLUMN public.product_intel_offers.image_url IS
    'Product image URL as published by the store. Loaded by the browser directly; never fetched or stored by the server.';

COMMENT ON COLUMN public.product_intel_own_variants.image_url IS
    'Product image URL from our own catalogue. Loaded by the browser directly; never fetched or stored by the server.';
