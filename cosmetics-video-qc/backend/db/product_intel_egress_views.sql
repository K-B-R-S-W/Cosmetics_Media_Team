-- =============================================================================
-- Additive, READ-ONLY objects for the Product Intel slim loaders
-- =============================================================================
--
-- ANALYSIS ONLY UNTIL YOU RUN IT. Nothing here has been executed.
--
-- RUN ORDER — WHEN TO RUN THIS FILE
--   * If you run `product_intel_slim_matches.sql` (the copy-and-swap):
--       run this file AFTER that swap completes. Its step 6a DROPs
--       `product_intel_matches_live` inside the swap transaction, because a view
--       binds to a table OID rather than a name and would otherwise go on reading
--       the table that the swap renames to `..._matches_old`. Its step 10 says the
--       same thing. If you forget, the view quietly serves stale rows.
--   * If you never run the slim script: run this file at any time. It touches no
--     table.
--   * Running it twice is safe: every object here is CREATE OR REPLACE (the view
--     and both functions), so a re-run updates the definitions in place.
--
--   The two FUNCTIONS need no re-create after a table swap: they are
--   `LANGUAGE sql`, `STABLE`, `SECURITY INVOKER`, and their bodies are parsed and
--   planned at CALL time, so `public.product_intel_matches` is resolved by NAME
--   on every execution (late binding). Only the VIEW needs the drop/recreate.
--
-- All three objects are additive and read-only:
--   * no table, column, constraint, policy, grant or row is created, altered or
--     deleted;
--   * the view is a plain SELECT and the two functions are STABLE + SECURITY
--     INVOKER, so they cannot write and they obey the CALLER's row level security
--     rather than the owner's.
--
-- WHY THEY EXIST
--   Step 2 stopped downloading the whole matches table. Two aggregates could
--   otherwise tempt a future caller back into reading every row in JavaScript,
--   so they are offered here as database-side answers instead:
--
--     1. `product_intel_matches_live` — the accepted+pending subset the list
--        loaders read. Filtering in the database is what makes the state filter
--        an index scan rather than a client-side `.filter()`.
--     2. `product_intel_verified_offer_counts()` — distinct verified offers per
--        store, which `trackedUrlCounts` currently pages through in JS.
--     3. `product_intel_brand_presence()` — the Brand Presence counts per
--        (brand, store), so that view never needs the offers table in memory.
--
--   They are OPTIONAL. The application works without them; the loaders already
--   filter and aggregate in the places where doing so is provably equivalent.
--   Apply these only if you want the aggregation to move into the database.
--
-- ORDER TO RUN WITHIN THIS FILE
--   1. `product_intel_matches_live` — safe at any time, read-only.
--   2. `product_intel_verified_offer_counts()` — safe at any time, read-only.
--   3. `product_intel_brand_presence()` — safe at any time, read-only.
--   None takes a long lock; each builds a view definition or a function body,
--   which is a catalog-only change. The first CALL of a function does the work.
--
-- ROLLBACK
--   DROP VIEW     public.product_intel_matches_live;
--   DROP FUNCTION public.product_intel_verified_offer_counts();
--   DROP FUNCTION public.product_intel_brand_presence();
--   Nothing else depends on them. Dropping them loses no data: they hold none.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. The accepted+pending subset the list loaders read.
--
--    A plain view, not a materialised one: a matview would need refreshing and
--    would therefore go stale in exactly the way the snapshot cache just stopped
--    doing. `security_invoker` keeps RLS in force for the caller rather than the
--    view owner, so this cannot become a way around the table's policy.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.product_intel_matches_live
WITH (security_invoker = true) AS
SELECT
    id,
    own_variant_id,
    store_id,
    offer_id,
    confidence,
    reason,
    state,
    system_rule,
    reviewed_by,
    reviewed_at,
    created_at,
    updated_at,
    evidence -> 'edition' AS edition
FROM public.product_intel_matches
WHERE state IN ('accepted', 'pending');

COMMENT ON VIEW public.product_intel_matches_live IS
    'The accepted+pending matches the Product Intel list loaders read. Rejected and sibling rows are excluded; the product-detail route reads those directly for one product.';

-- -----------------------------------------------------------------------------
-- 2. Distinct VERIFIED offers per store.
--
--    The exact predicate of `trackedUrlCounts` in the Next.js server, so the
--    number cannot drift from what tracked mode would fetch. Returns one row per
--    store with at least one verified offer.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.product_intel_verified_offer_counts()
RETURNS TABLE (store_id uuid, verified_offers bigint)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
    SELECT m.store_id, count(DISTINCT m.offer_id) AS verified_offers
    FROM public.product_intel_matches m
    WHERE m.state = 'accepted'
      AND m.confidence IN ('barcode_verified', 'confirmed')
    GROUP BY m.store_id
$$;

COMMENT ON FUNCTION public.product_intel_verified_offer_counts() IS
    'Distinct verified offers per store. Same predicate as trackedUrlCounts, computed in the database.';

-- -----------------------------------------------------------------------------
-- 3. Brand Presence counts per (brand, store).
--
--    The matrix in `buildBrandMatrix` needs, per brand and store: how many
--    offers there are, how many are in stock and priced, and whether the brand
--    has a page. This returns the first two; the brand-page flag stays in
--    `product_intel_brand_listings`, which is 1 small table already.
--
--    `available_count` matches the matrix's own test exactly:
--    stock_state = 'in_stock' AND effective_price_lkr > 0.
--
--    There is deliberately NO `removed_at IS NULL` filter. `buildBrandMatrix`
--    counts every stored offer for the brand and does not exclude a removed one,
--    so adding that filter here would make the view disagree with the table the
--    page renders. A view that is "more correct" than the page is a wrong answer.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.product_intel_brand_presence()
RETURNS TABLE (
    brand_key text,
    store_id uuid,
    offer_count bigint,
    available_count bigint
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
    SELECT
        o.brand_key,
        o.store_id,
        count(*) AS offer_count,
        count(*) FILTER (
            WHERE o.stock_state = 'in_stock'
              AND o.effective_price_lkr > 0
        ) AS available_count
    FROM public.product_intel_offers o
    WHERE o.brand_key IS NOT NULL
      AND o.brand_key <> ''
    GROUP BY o.brand_key, o.store_id
$$;

COMMENT ON FUNCTION public.product_intel_brand_presence() IS
    'Per (brand, store) offer and in-stock counts for Brand Presence. Matches the matrix cell predicates.';

-- -----------------------------------------------------------------------------
-- 4. SANITY CHECKS after applying. Each must agree with what the pages show.
-- -----------------------------------------------------------------------------
-- 4a. The live view's partition: 1,768 accepted + 266 pending = 2,034.
SELECT state, count(*) FROM public.product_intel_matches_live GROUP BY state ORDER BY state;

-- 4b. Verified offers per store must equal the tracked_urls the Stores page shows.
SELECT * FROM public.product_intel_verified_offer_counts() ORDER BY verified_offers DESC;

-- 4c. Brand presence must reproduce the matrix cells: pick one brand and compare
--     the numbers to the Brand Presence table for the same store.
SELECT * FROM public.product_intel_brand_presence()
WHERE brand_key = 'cerave'
ORDER BY offer_count DESC;
