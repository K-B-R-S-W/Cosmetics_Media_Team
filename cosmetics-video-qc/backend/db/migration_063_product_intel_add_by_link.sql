-- 063_product_intel_add_by_link.sql
-- Product Intel: add ONE of our products from a pasted link and match it.
--
-- The job reuses product_intel_checks: until the product is registered it has a
-- handle and no own_product_id. A product added this way is marked added_via.
--
-- Additive and idempotent. Safe to re-run.

ALTER TABLE public.product_intel_checks
    ALTER COLUMN own_product_id DROP NOT NULL;

ALTER TABLE public.product_intel_checks
    ADD COLUMN IF NOT EXISTS product_handle TEXT;

-- One active add per link: a double click returns the first one.
CREATE UNIQUE INDEX IF NOT EXISTS uq_product_intel_checks_active_handle
    ON public.product_intel_checks (product_handle)
    WHERE status IN ('queued', 'running') AND product_handle IS NOT NULL;

ALTER TABLE public.product_intel_own_products
    ADD COLUMN IF NOT EXISTS added_via TEXT CHECK (added_via IN ('link'));
