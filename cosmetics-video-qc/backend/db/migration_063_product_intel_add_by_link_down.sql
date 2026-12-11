-- Reverses 063. DELETES the add-by-link jobs that never registered a product
-- (own_product_id IS NULL): get approval before running this.
-- Products and matches added from a link are kept.

DROP INDEX IF EXISTS public.uq_product_intel_checks_active_handle;
DELETE FROM public.product_intel_checks WHERE own_product_id IS NULL;
ALTER TABLE public.product_intel_checks ALTER COLUMN own_product_id SET NOT NULL;
ALTER TABLE public.product_intel_checks DROP COLUMN IF EXISTS product_handle;
ALTER TABLE public.product_intel_own_products DROP COLUMN IF EXISTS added_via;
