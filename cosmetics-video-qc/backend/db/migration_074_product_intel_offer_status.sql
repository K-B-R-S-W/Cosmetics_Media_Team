-- migration 074: competitor product status (Product Intel).
--
-- Four nullable columns on product_intel_offers and four new change types.
-- Additive and idempotent: no row is rewritten, nothing is deleted. Safe to re-run.
--
--   out_of_stock_since  first read of the current unbroken out-of-stock run
--   preorder            NULL = never read with status detection
--   low_stock_left      the count the store publishes when stock is low
--   gone_confirmed_at   a complete full scan still missed it 30+ days after removal

BEGIN;

ALTER TABLE public.product_intel_offers
    ADD COLUMN IF NOT EXISTS out_of_stock_since TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS preorder BOOLEAN,
    ADD COLUMN IF NOT EXISTS low_stock_left INTEGER,
    ADD COLUMN IF NOT EXISTS gone_confirmed_at TIMESTAMPTZ;

-- Widening a CHECK can only accept more rows, never reject one that was valid.
ALTER TABLE public.product_intel_events
    DROP CONSTRAINT IF EXISTS product_intel_events_event_type_check;

ALTER TABLE public.product_intel_events
    ADD CONSTRAINT product_intel_events_event_type_check
    CHECK (event_type IN (
        'new_product', 'price_increase', 'price_decrease',
        'discount_started', 'discount_ended', 'sold_out', 'back_in_stock',
        'removed_product',
        'out_30_days', 'gone_30_days', 'preorder_started', 'low_stock'
    ));

COMMIT;
