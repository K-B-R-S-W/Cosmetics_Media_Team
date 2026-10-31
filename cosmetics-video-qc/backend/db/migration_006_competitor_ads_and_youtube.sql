-- ==============================================================================
-- Migration 006: Competitor Ad Monitoring & YouTube Duration / Shorts Tracking
-- Master Spec v1 (§14, §21) + Phase 13 Architecture
-- ==============================================================================

-- 1. Add duration_seconds to own_posts and competitor_posts for Shorts/video segmentation
ALTER TABLE own_posts 
    ADD COLUMN IF NOT EXISTS duration_seconds INTEGER;

ALTER TABLE competitor_posts 
    ADD COLUMN IF NOT EXISTS duration_seconds INTEGER;

CREATE INDEX IF NOT EXISTS idx_own_posts_duration 
    ON own_posts(duration_seconds);

CREATE INDEX IF NOT EXISTS idx_competitor_posts_duration 
    ON competitor_posts(duration_seconds);

-- 2. Create competitor_ads table
CREATE TABLE IF NOT EXISTS competitor_ads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    competitor_name TEXT NOT NULL,
    platform TEXT NOT NULL CHECK (platform IN ('meta', 'tiktok')),
    ad_archive_id TEXT,
    source TEXT NOT NULL CHECK (source IN ('meta_ad_library', 'tiktok_eu_library', 'tiktok_creative_center')),
    ad_text TEXT,
    ad_format TEXT,
    cta_text TEXT,
    publisher_platforms JSONB DEFAULT '[]'::jsonb,
    is_active BOOLEAN DEFAULT true,
    start_date DATE,
    end_date DATE,
    reach_estimate TEXT,
    spend_range TEXT,
    budget_tier TEXT,
    country_captured TEXT,
    creative_urls JSONB DEFAULT '[]'::jsonb,
    ad_detail_url TEXT,
    captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Performance indexes for ad intelligence queries
CREATE INDEX IF NOT EXISTS idx_competitor_ads_lookup 
    ON competitor_ads(competitor_name, platform, is_active);

CREATE INDEX IF NOT EXISTS idx_competitor_ads_captured 
    ON competitor_ads(captured_at DESC);
