-- 052_product_intel_feed_checkpoints.sql
-- Product Intel: resume a Shopify feed scan at the page that got HTTP 429.
--
-- WHY
--   A blocked feed scan already keeps the products it read: they are upserted
--   before the block ends the run. What it loses is the CURSOR. The next scan
--   restarts at page 1 and re-spends the same rate-limit allowance, so a store
--   that is blocked at page 4 can never get past it: every attempt pays pages
--   1-3 again and is refused at the same place.
--
--   This table is that cursor. One row per (store, feed pass), so the plain feed
--   and the country=LK variants feed advance independently.
--
-- EXTENDED KEY
--   page_size and feed_host are stored with the cursor because a page number
--   only means something against a fixed page size and a fixed hostname. A
--   checkpoint saved at limit=250 from one host must not be resumed at limit=100
--   on another: page 4 would not be the same place. A mismatch discards the
--   checkpoint and the scan starts at page 1 (see feed_checkpoints.py).
--
-- ADDITIVE ONLY, Product Intel only, idempotent. No existing table, column,
-- index, policy or row is altered, and no other feature reads this table.

CREATE TABLE IF NOT EXISTS public.product_intel_feed_checkpoints (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.product_intel_stores(id) ON DELETE CASCADE,
    -- The two feeds are separate catalogues of the same store, never a shared
    -- cursor: our own store is read with country=LK, every competitor plain.
    feed_pass TEXT NOT NULL CHECK (feed_pass IN ('plain', 'country_lk')),
    -- The page that was REFUSED. The next run starts here, not at the page after:
    -- the refused page was never read.
    next_page INTEGER NOT NULL CHECK (next_page >= 1),
    pages_read_total INTEGER NOT NULL DEFAULT 0,
    -- Telemetry: how much had been read when the 429 landed.
    pages_read_before_last_429 INTEGER,
    products_read_total INTEGER NOT NULL DEFAULT 0,
    -- The runs that fed this pass. Their rows are what the final Complete run
    -- must treat as "read in this catalogue", so a resumed scan cannot count the
    -- products of an earlier run as missing and eventually remove them.
    contributing_scan_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    last_429_at TIMESTAMPTZ,
    -- A page number is meaningless without these two. Both are compared on read.
    page_size INTEGER NOT NULL CHECK (page_size >= 1),
    feed_host TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (store_id, feed_pass)
);

-- One checkpoint per store per pass; the UNIQUE constraint above is the lookup
-- key and the concurrency guard. This index serves the staleness sweep.
CREATE INDEX IF NOT EXISTS product_intel_feed_checkpoints_updated_idx
    ON public.product_intel_feed_checkpoints (updated_at DESC);

ALTER TABLE public.product_intel_feed_checkpoints ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.product_intel_feed_checkpoints FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_feed_checkpoints TO service_role;
