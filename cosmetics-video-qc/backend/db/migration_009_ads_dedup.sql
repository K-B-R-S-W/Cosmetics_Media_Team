BEGIN;

CREATE TABLE IF NOT EXISTS public.competitor_ads_dedup_backup_009 AS
SELECT * FROM public.competitor_ads
WHERE false;
ALTER TABLE public.competitor_ads_dedup_backup_009 ENABLE ROW LEVEL SECURITY;

INSERT INTO public.competitor_ads_dedup_backup_009
SELECT a.* FROM public.competitor_ads a
JOIN (
    SELECT platform, ad_archive_id FROM public.competitor_ads
    WHERE ad_archive_id IS NOT NULL
    GROUP BY platform, ad_archive_id HAVING count(*) > 1
) d USING (platform, ad_archive_id);

WITH ranked AS (
    SELECT *,
           first_value(id) OVER w_old AS canonical_id,
           first_value(id) OVER w_new AS newest_id
    FROM public.competitor_ads
    WHERE ad_archive_id IS NOT NULL
    WINDOW w_old AS (PARTITION BY platform, ad_archive_id ORDER BY captured_at ASC, id ASC),
           w_new AS (PARTITION BY platform, ad_archive_id ORDER BY captured_at DESC, id DESC)
), pairs AS (
    SELECT DISTINCT canonical_id, newest_id FROM ranked WHERE canonical_id <> newest_id
)
UPDATE public.competitor_ads old
SET competitor_name = newest.competitor_name, source = newest.source,
    ad_text = newest.ad_text, ad_format = newest.ad_format, cta_text = newest.cta_text,
    publisher_platforms = newest.publisher_platforms, is_active = newest.is_active,
    start_date = newest.start_date, end_date = newest.end_date,
    reach_estimate = newest.reach_estimate, spend_range = newest.spend_range,
    budget_tier = newest.budget_tier, country_captured = newest.country_captured,
    creative_urls = newest.creative_urls, ad_detail_url = newest.ad_detail_url
FROM pairs p JOIN public.competitor_ads newest ON newest.id = p.newest_id
WHERE old.id = p.canonical_id;

DELETE FROM public.competitor_ads a
USING public.competitor_ads keep
WHERE a.platform = keep.platform AND a.ad_archive_id = keep.ad_archive_id
  AND a.ad_archive_id IS NOT NULL
  AND (a.captured_at, a.id) > (keep.captured_at, keep.id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_competitor_ads_platform_archive
    ON public.competitor_ads(platform, ad_archive_id);
COMMIT;

-- Down (manual, explicit columns): drop the unique index, delete identities in
-- the backup, then INSERT the exact schema columns from competitor_ads_dedup_backup_009.
