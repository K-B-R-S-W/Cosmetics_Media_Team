BEGIN;
DROP INDEX IF EXISTS public.uq_competitor_ads_platform_archive;

DELETE FROM public.competitor_ads current_row
USING public.competitor_ads_dedup_backup_009 backup_row
WHERE current_row.platform = backup_row.platform
  AND current_row.ad_archive_id = backup_row.ad_archive_id;

INSERT INTO public.competitor_ads (
    id, competitor_name, platform, ad_archive_id, source, ad_text, ad_format,
    cta_text, publisher_platforms, is_active, start_date, end_date,
    reach_estimate, spend_range, budget_tier, country_captured,
    creative_urls, ad_detail_url, captured_at
)
SELECT
    id, competitor_name, platform, ad_archive_id, source, ad_text, ad_format,
    cta_text, publisher_platforms, is_active, start_date, end_date,
    reach_estimate, spend_range, budget_tier, country_captured,
    creative_urls, ad_detail_url, captured_at
FROM public.competitor_ads_dedup_backup_009;
COMMIT;
