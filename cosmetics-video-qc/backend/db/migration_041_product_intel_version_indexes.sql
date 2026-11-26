-- 041_product_intel_version_indexes.sql
-- Product Intel: index the columns the data-version token reads.
--
-- The /api/product-intel/version probe (polled once a minute per visible tab)
-- reads the newest value of each KPI input. Without an index on the sort
-- column, `product_intel_matches.updated_at` took about 1.5 s per poll; with
-- these indexes every read is an index-only first row.
--
-- Additive, Product Intel tables only, idempotent.

CREATE INDEX IF NOT EXISTS product_intel_matches_updated_idx
    ON public.product_intel_matches (updated_at DESC);

CREATE INDEX IF NOT EXISTS product_intel_store_scans_finished_idx
    ON public.product_intel_store_scans (finished_at DESC);

CREATE INDEX IF NOT EXISTS product_intel_review_decisions_created_idx
    ON public.product_intel_review_decisions (created_at DESC);
