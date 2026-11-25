-- 036_product_intel_matching.sql
-- Product Intel (RUN 17): matches, review audit trail, brand aliases,
-- exclusion rules and cheap brand listings.
--
-- A match row is the current decision for one (our variant, store, offer)
-- tuple. Every review action is appended to product_intel_review_decisions;
-- the reviewer is a user id, never an email or name.
--
-- Additive and idempotent. Safe to re-run.

CREATE TABLE IF NOT EXISTS public.product_intel_matches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    own_variant_id UUID NOT NULL REFERENCES public.product_intel_own_variants(id) ON DELETE CASCADE,
    store_id UUID NOT NULL REFERENCES public.product_intel_stores(id),
    offer_id UUID NOT NULL REFERENCES public.product_intel_offers(id) ON DELETE CASCADE,
    confidence TEXT NOT NULL CHECK (confidence IN (
        'barcode_verified', 'confirmed', 'manufacturer_code',
        'name_strong', 'name_medium', 'name_weak', 'barcode_conflict'
    )),
    state TEXT NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending', 'accepted', 'rejected', 'sibling')),
    reason TEXT NOT NULL CHECK (reason IN (
        'medium_name', 'weak_name', 'barcode_conflict', 'size_ambiguous',
        'edition_unverified', 're_review', 'strong_name', 'barcode',
        'manufacturer_code'
    )),
    evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
    evidence_hash TEXT NOT NULL,
    first_seen_scan_id UUID REFERENCES public.product_intel_scans(id),
    last_seen_scan_id UUID REFERENCES public.product_intel_scans(id),
    reviewed_by UUID,
    reviewed_at TIMESTAMPTZ,
    review_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (own_variant_id, store_id, offer_id)
);

CREATE TABLE IF NOT EXISTS public.product_intel_review_decisions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    match_id UUID NOT NULL REFERENCES public.product_intel_matches(id) ON DELETE CASCADE,
    decision TEXT NOT NULL CHECK (decision IN ('confirm', 'reject', 'different_variant', 'undo')),
    previous_state TEXT,
    evidence_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    reviewer_id UUID NOT NULL,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.product_intel_brand_aliases (
    alias_key TEXT PRIMARY KEY,
    canonical_key TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.product_intel_exclusion_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rule_key TEXT NOT NULL UNIQUE,
    rule_type TEXT NOT NULL CHECK (rule_type IN (
        'sku_prefix', 'title_regex', 'zero_price', 'non_product', 'non_lkr', 'manual'
    )),
    pattern TEXT,
    reason TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.product_intel_brand_listings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.product_intel_stores(id) ON DELETE CASCADE,
    brand_key TEXT NOT NULL,
    listing_url TEXT NOT NULL,
    scan_id UUID REFERENCES public.product_intel_scans(id),
    detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (store_id, brand_key)
);

CREATE INDEX IF NOT EXISTS product_intel_matches_queue_idx
    ON public.product_intel_matches (state, confidence, created_at);

CREATE INDEX IF NOT EXISTS product_intel_matches_own_idx
    ON public.product_intel_matches (own_variant_id, state);

CREATE INDEX IF NOT EXISTS product_intel_matches_store_idx
    ON public.product_intel_matches (store_id, state);

CREATE INDEX IF NOT EXISTS product_intel_review_decisions_match_idx
    ON public.product_intel_review_decisions (match_id, created_at DESC);

INSERT INTO public.product_intel_brand_aliases (alias_key, canonical_key) VALUES
    ('lorealparis', 'loreal'),
    ('lorealprofessionnel', 'loreal'),
    ('lorealprofessional', 'loreal')
ON CONFLICT (alias_key) DO NOTHING;

INSERT INTO public.product_intel_exclusion_rules (rule_key, rule_type, pattern, reason) VALUES
    ('bundle_sku_prefix', 'sku_prefix', 'BU', 'Bundle SKU'),
    ('bundle_title', 'title_regex', '\b(set|kit|duo|trio|combo|bundle|gift)\b', 'Bundle-like title'),
    ('zero_or_missing_price', 'zero_price', NULL, 'Zero or missing price'),
    ('non_product', 'non_product', 'consultation|beauty consultation', 'Non-product item'),
    ('non_lkr_currency', 'non_lkr', NULL, 'Currency other than LKR'),
    ('manual_exclusion', 'manual', NULL, 'Manually excluded')
ON CONFLICT (rule_key) DO NOTHING;

ALTER TABLE public.product_intel_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_intel_review_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_intel_brand_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_intel_exclusion_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_intel_brand_listings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.product_intel_matches FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.product_intel_review_decisions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.product_intel_brand_aliases FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.product_intel_exclusion_rules FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.product_intel_brand_listings FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_matches TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_review_decisions TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_brand_aliases TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_exclusion_rules TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_brand_listings TO service_role;
