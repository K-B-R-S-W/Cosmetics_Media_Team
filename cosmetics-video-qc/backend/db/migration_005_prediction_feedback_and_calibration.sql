-- ==============================================================================
-- Migration 005: Prediction Feedback, Actuals Logging & Error Calibration
-- Master Spec v1 (§17, §18) + Phase 12 Architecture
-- ==============================================================================

-- 1. Widen checkpoint CHECK constraint on prediction_actuals to 24h/72h/7d/30d
ALTER TABLE prediction_actuals 
    DROP CONSTRAINT IF EXISTS prediction_actuals_checkpoint_check;

ALTER TABLE prediction_actuals 
    ADD CONSTRAINT prediction_actuals_checkpoint_check 
    CHECK (checkpoint IN ('24h', '72h', '7d', '30d'));

-- 2. Add UNIQUE constraint to prediction_actuals to prevent duplicate checkpoint entries
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint 
        WHERE conname = 'uq_prediction_actuals_run_checkpoint'
    ) THEN
        ALTER TABLE prediction_actuals 
            ADD CONSTRAINT uq_prediction_actuals_run_checkpoint 
            UNIQUE (prediction_run_id, checkpoint);
    END IF;
END $$;

-- 3. Add video-to-post publishing link columns and calibration persistence to prediction_runs
ALTER TABLE prediction_runs 
    ADD COLUMN IF NOT EXISTS published_post_url TEXT,
    ADD COLUMN IF NOT EXISTS published_platform_post_id TEXT,
    ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS post_linked_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS is_link_locked BOOLEAN DEFAULT false,
    ADD COLUMN IF NOT EXISTS calibration_factor NUMERIC(4, 3) DEFAULT 1.000,
    ADD COLUMN IF NOT EXISTS content_type TEXT,
    ADD COLUMN IF NOT EXISTS product_category TEXT,
    ADD COLUMN IF NOT EXISTS timing_score NUMERIC(4, 3) DEFAULT 1.000;

-- 4. Update prediction_calibration schema for 3-tier cascade aggregation
ALTER TABLE prediction_calibration 
    ADD COLUMN IF NOT EXISTS product_category TEXT NOT NULL DEFAULT '__ALL__',
    ADD COLUMN IF NOT EXISTS calibration_factor NUMERIC(4, 3) DEFAULT 1.000;

-- Drop legacy (platform, content_type) unique constraint if present and create (platform, content_type, product_category)
ALTER TABLE prediction_calibration 
    DROP CONSTRAINT IF EXISTS prediction_calibration_platform_content_type_key;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint 
        WHERE conname = 'uq_prediction_calibration_cascade'
    ) THEN
        ALTER TABLE prediction_calibration 
            ADD CONSTRAINT uq_prediction_calibration_cascade 
            UNIQUE (platform, content_type, product_category);
    END IF;
END $$;

-- 5. Performance index on prediction_runs for checkpoint scanning
CREATE INDEX IF NOT EXISTS idx_prediction_runs_link_active 
    ON prediction_runs(is_link_locked, run_type, published_at);
