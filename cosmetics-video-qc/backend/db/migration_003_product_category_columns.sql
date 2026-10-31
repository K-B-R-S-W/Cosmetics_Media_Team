-- migration_003_product_category_columns.sql
-- Phase 10: Multi-attribute comparable retrieval & prediction persistence widening

-- 1. Add product_category column to post pools
ALTER TABLE own_posts ADD COLUMN IF NOT EXISTS product_category TEXT;
ALTER TABLE competitor_posts ADD COLUMN IF NOT EXISTS product_category TEXT;

-- 2. Composite indexes for high-speed multi-attribute comparable retrieval
CREATE INDEX IF NOT EXISTS idx_own_posts_cat_type ON own_posts(platform, content_type, product_category);
CREATE INDEX IF NOT EXISTS idx_competitor_posts_cat_type ON competitor_posts(platform, content_type, product_category);

-- 3. CRITICAL: Widen confidence_range_width to prevent numeric field overflow on real view spreads
ALTER TABLE prediction_runs ALTER COLUMN confidence_range_width TYPE NUMERIC(12, 2);
