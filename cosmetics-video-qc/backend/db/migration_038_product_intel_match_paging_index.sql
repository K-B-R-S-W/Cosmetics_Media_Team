-- 038_product_intel_match_paging_index.sql
-- Product Intel: keyset pagination index for the largest table.
--
-- product_intel_matches can hold tens of thousands of rows per store. The
-- store filter plus `ORDER BY id` was sorted on every page and one page hit the
-- PostgREST 2-minute statement timeout on a 77k-row store. This composite index
-- makes (store_id, id) range scans cheap.
--
-- Additive and idempotent. Touches only a Product Intel table.

CREATE INDEX IF NOT EXISTS product_intel_matches_store_id_idx
    ON public.product_intel_matches (store_id, id);
