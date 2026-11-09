-- ==============================================================================
-- Migration 019 (P5 STEP 1): the competitor's own website domain as its own field.
--
-- `profile_url` keeps meaning "the link of this platform row" (a facebook.com,
-- instagram.com or tiktok.com URL). The brand's own website is a different fact, so it
-- gets its own nullable column, plus up to three alternate domains for matching
-- (Spa Ceylon: lk.spaceylon.com + spaceylon.com, watsan.lk: watsans.lk + watsans.com).
--
-- Additive and idempotent: no existing column changes meaning and no row is rewritten.
-- It also widens the ad `source` check so the TikTok Spark capture has its own source
-- value next to the existing ones (no ad id or fingerprint is affected).
-- ==============================================================================

ALTER TABLE competitors ADD COLUMN IF NOT EXISTS website_domain TEXT;
ALTER TABLE competitors ADD COLUMN IF NOT EXISTS alternate_domains JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE competitor_ads DROP CONSTRAINT IF EXISTS competitor_ads_source_check;
ALTER TABLE competitor_ads ADD CONSTRAINT competitor_ads_source_check
    CHECK (source IN ('meta_ad_library', 'tiktok_eu_library', 'tiktok_creative_center', 'tiktok_spark'));
