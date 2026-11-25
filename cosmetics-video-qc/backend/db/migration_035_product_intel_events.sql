-- 035_product_intel_events.sql
-- Product Intel (RUN 17): the change log.
--
-- The current state is in 034; this table records only events, never a full
-- snapshot per scan. Event creation is gated by the scan rules in the service
-- layer (only valid scans, never Unknown stock transitions, removals only after
-- two consecutive Complete Full-catalogue scans).
--
-- Additive and idempotent. Safe to re-run.

CREATE TABLE IF NOT EXISTS public.product_intel_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.product_intel_stores(id),
    entity_type TEXT NOT NULL CHECK (entity_type IN ('offer', 'own_variant')),
    offer_id UUID REFERENCES public.product_intel_offers(id) ON DELETE CASCADE,
    own_variant_id UUID REFERENCES public.product_intel_own_variants(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL CHECK (event_type IN (
        'new_product', 'price_increase', 'price_decrease',
        'discount_started', 'discount_ended', 'sold_out', 'back_in_stock',
        'removed_product'
    )),
    previous_value JSONB,
    current_value JSONB,
    change_pct NUMERIC(9, 3),
    change_lkr NUMERIC(12, 2),
    scan_id UUID NOT NULL REFERENCES public.product_intel_scans(id),
    observed_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((offer_id IS NOT NULL) <> (own_variant_id IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_intel_events_once
    ON public.product_intel_events
    (scan_id, event_type, entity_type, COALESCE(offer_id, own_variant_id));

CREATE INDEX IF NOT EXISTS product_intel_events_store_time_idx
    ON public.product_intel_events (store_id, observed_at DESC);

CREATE INDEX IF NOT EXISTS product_intel_events_type_time_idx
    ON public.product_intel_events (event_type, observed_at DESC);

CREATE INDEX IF NOT EXISTS product_intel_events_offer_time_idx
    ON public.product_intel_events (offer_id, observed_at DESC);

ALTER TABLE public.product_intel_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.product_intel_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_events TO service_role;
