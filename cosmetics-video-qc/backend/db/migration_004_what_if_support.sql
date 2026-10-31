-- Migration 004: What-If / Counterfactual Simulation Support (Phase 11)
-- Enables standalone pre-production scenario persistence, scenario metadata auditability,
-- and unmasked presenter uncertainty columns.

-- 1. Allow video_id to be NULL for standalone pre-production simulations
ALTER TABLE prediction_runs ALTER COLUMN video_id DROP NOT NULL;

-- 2. Widen run_type CHECK constraint to support 'what_if_scenario' and 'what_if_preproduction'
ALTER TABLE prediction_runs DROP CONSTRAINT IF EXISTS prediction_runs_run_type_check;
ALTER TABLE prediction_runs ADD CONSTRAINT prediction_runs_run_type_check 
    CHECK (run_type IN ('automated_post_qc', 'what_if_scenario', 'what_if_preproduction'));

-- 3. Add scenario_name and scenario_params JSONB to store simulation parameters & deltas
ALTER TABLE prediction_runs ADD COLUMN IF NOT EXISTS scenario_name TEXT;
ALTER TABLE prediction_runs ADD COLUMN IF NOT EXISTS scenario_params JSONB DEFAULT '{}'::jsonb;

-- 4. Add presenter uncertainty persistence columns (NULLable without masking defaults)
ALTER TABLE prediction_runs ADD COLUMN IF NOT EXISTS presenter_spread_multiplier NUMERIC(4, 2);
ALTER TABLE prediction_runs ADD COLUMN IF NOT EXISTS is_new_presenter BOOLEAN;

-- 5. Create performance indexes for scenario queries
CREATE INDEX IF NOT EXISTS idx_prediction_runs_run_type ON prediction_runs(run_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_prediction_runs_job_id ON prediction_runs(job_id);
