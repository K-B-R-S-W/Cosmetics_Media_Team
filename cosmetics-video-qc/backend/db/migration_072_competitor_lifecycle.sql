-- 072_competitor_lifecycle.sql
-- Competitor lifecycle: non-direct flag, per-section visibility switches, the
-- custom-site product URL prefix, and one transactional purge function.
--
-- STRICTLY ADDITIVE and IDEMPOTENT:
--   * new columns carry defaults that keep every existing row behaving exactly as
--     before (direct, social on, ads on, Product Intel on);
--   * the function only runs when something calls it (the Settings delete button).

-- ------------------------------------------------------------ competitors ----
-- is_direct = false -> "show only": visible, scanned, never used in a calculation.
ALTER TABLE public.competitors ADD COLUMN IF NOT EXISTS is_direct BOOLEAN NOT NULL DEFAULT true;
-- Section switches: OFF hides (and excludes) that section's data; the data is kept.
ALTER TABLE public.competitors ADD COLUMN IF NOT EXISTS show_social BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.competitors ADD COLUMN IF NOT EXISTS show_ads BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.competitors ADD COLUMN IF NOT EXISTS show_product_intel BOOLEAN NOT NULL DEFAULT true;

-- ------------------------------------------------------ product_intel_stores --
-- URL path segment of a product-detail page on a custom (non Shopify / WooCommerce)
-- site, e.g. 'product' for https://shop.example/product/some-name.
ALTER TABLE public.product_intel_stores ADD COLUMN IF NOT EXISTS custom_product_prefix TEXT;
-- Mirrors competitors.is_direct so Product Intel can exclude a store from its
-- calculations without reading the competitors table.
ALTER TABLE public.product_intel_stores ADD COLUMN IF NOT EXISTS counts_in_analysis BOOLEAN NOT NULL DEFAULT true;

-- ------------------------------------------------------------------ purge -----
-- Deletes EVERYTHING that belongs to one tracked competitor brand, in one
-- transaction (a PL/pgSQL function body is atomic: any error rolls all of it back).
--
--   p_name    the brand name as stored in competitors.name
--   p_domains the brand's website domains (website_domain + alternate_domains);
--             the matching Product Intel store rows are removed with all scans,
--             offers, matches, events, suggestions and cached reads.
--
-- Own brands (is_own = true) are never purged here and neither is an own store.
-- Returns a JSON object of deleted row counts per area, for the audit message.
CREATE OR REPLACE FUNCTION public.purge_competitor_data(p_name TEXT, p_domains TEXT[] DEFAULT ARRAY[]::TEXT[])
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    v_name TEXT := lower(btrim(coalesce(p_name, '')));
    v_counts JSONB := '{}'::jsonb;
    v_n BIGINT;
    v_store_ids UUID[];
BEGIN
    IF v_name = '' THEN
        RAISE EXCEPTION 'purge_competitor_data: a competitor name is required';
    END IF;
    IF EXISTS (SELECT 1 FROM public.competitors WHERE lower(btrim(name)) = v_name AND is_own = true) THEN
        RAISE EXCEPTION 'purge_competitor_data: % is an own brand and is never purged', p_name;
    END IF;

    -- Social: posts (post_metric_snapshots, post_watchlist and post_growth_hidden
    -- cascade from competitor_posts) and the per-account snapshots.
    DELETE FROM public.competitor_posts WHERE lower(btrim(competitor_name)) = v_name;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('posts', v_n);

    DELETE FROM public.post_metric_snapshots WHERE lower(btrim(competitor_name)) = v_name;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('post_snapshots', v_n);

    DELETE FROM public.competitor_account_snapshots WHERE lower(btrim(competitor_name)) = v_name;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('account_snapshots', v_n);

    -- Ads (competitor_ad_snapshots cascade from competitor_ads).
    DELETE FROM public.competitor_ads WHERE lower(btrim(competitor_name)) = v_name;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('ads', v_n);

    -- KPI figures typed or imported for this account.
    DELETE FROM public.kpi_manual_metrics WHERE lower(btrim(account)) = v_name;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('kpi_metrics', v_n);

    DELETE FROM public.kpi_targets WHERE lower(btrim(account)) = v_name;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('kpi_targets', v_n);

    -- Product Intel: every store of this brand, children first (most foreign keys
    -- to product_intel_stores have no ON DELETE action).
    SELECT coalesce(array_agg(id), ARRAY[]::UUID[]) INTO v_store_ids
    FROM public.product_intel_stores
    WHERE is_own = false
      AND lower(domain) = ANY (SELECT lower(btrim(d)) FROM unnest(coalesce(p_domains, ARRAY[]::TEXT[])) AS d WHERE btrim(d) <> '');

    IF cardinality(v_store_ids) > 0 THEN
        DELETE FROM public.product_intel_suggestions WHERE store_id = ANY (v_store_ids);
        DELETE FROM public.product_intel_events WHERE store_id = ANY (v_store_ids);
        DELETE FROM public.product_intel_matches WHERE store_id = ANY (v_store_ids);
        DELETE FROM public.product_intel_offers WHERE store_id = ANY (v_store_ids);
        GET DIAGNOSTICS v_n = ROW_COUNT;
        v_counts := v_counts || jsonb_build_object('store_offers', v_n);
        DELETE FROM public.product_intel_scan_jobs WHERE store_id = ANY (v_store_ids);
        DELETE FROM public.product_intel_store_scans WHERE store_id = ANY (v_store_ids);
        DELETE FROM public.product_intel_stores WHERE id = ANY (v_store_ids);
        GET DIAGNOSTICS v_n = ROW_COUNT;
        v_counts := v_counts || jsonb_build_object('stores', v_n);

        -- A cached Product Intel snapshot must not outlive the rows it summarised.
        UPDATE public.product_intel_data_epoch
        SET epoch = epoch + 1, reason = 'competitor_purge', bumped_at = now(), updated_at = now()
        WHERE id = 1;
    END IF;

    -- The competitor rows themselves (competitor_profile_snapshots cascade).
    DELETE FROM public.competitors WHERE lower(btrim(name)) = v_name AND is_own = false;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('competitor_rows', v_n);

    RETURN v_counts;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_competitor_data(TEXT, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_competitor_data(TEXT, TEXT[]) TO service_role;
