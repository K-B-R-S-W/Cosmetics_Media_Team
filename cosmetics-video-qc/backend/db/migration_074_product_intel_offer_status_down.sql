-- 074 DOWN: drops the four status columns. It deletes the four new change types
-- first, because the narrower CHECK would reject them. Never run by the migrator.

BEGIN;

DELETE FROM public.product_intel_events
    WHERE event_type IN ('out_30_days', 'gone_30_days', 'preorder_started', 'low_stock');

ALTER TABLE public.product_intel_events
    DROP CONSTRAINT IF EXISTS product_intel_events_event_type_check;

ALTER TABLE public.product_intel_events
    ADD CONSTRAINT product_intel_events_event_type_check
    CHECK (event_type IN (
        'new_product', 'price_increase', 'price_decrease',
        'discount_started', 'discount_ended', 'sold_out', 'back_in_stock',
        'removed_product'
    ));

ALTER TABLE public.product_intel_offers
    DROP COLUMN IF EXISTS out_of_stock_since,
    DROP COLUMN IF EXISTS preorder,
    DROP COLUMN IF EXISTS low_stock_left,
    DROP COLUMN IF EXISTS gone_confirmed_at;

COMMIT;
