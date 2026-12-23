-- ==============================================================================
-- Cosmetics.lk Video Analyzer & Content Intelligence — Supabase / PostgreSQL Schema
-- Master Spec v1 (Phases 1-14 Consolidated Schema)
-- ==============================================================================

BEGIN;

-- Enable required extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS vector;

-- ------------------------------------------------------------------------------
-- 1. Object Storage (intentionally not provisioned here)
-- ------------------------------------------------------------------------------
-- Supabase Storage buckets are NOT created: videos, frames, reports and exports
-- live in the private Cloudflare R2 bucket (see P1.2). Nothing in this schema
-- depends on storage.buckets, so this file can be applied to a fresh project as is.

-- ------------------------------------------------------------------------------
-- 2. Core Analysis Tables
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS videos (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    filename TEXT NOT NULL,
    file_path TEXT NOT NULL,
    storage_path TEXT,
    duration_sec NUMERIC(8, 3),
    fps NUMERIC(6, 2),
    width INTEGER,
    height INTEGER,
    aspect_ratio TEXT,
    file_size_bytes BIGINT,
    sha256_hash TEXT UNIQUE,
    perceptual_hash TEXT,
    root_video_id UUID,    -- migration 075: the original upload of a fixed version
    previous_job_id UUID,  -- migration 075: the version it is compared with
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS analysis_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    video_id UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    target_platforms JSONB NOT NULL DEFAULT '["all"]'::jsonb,
    status TEXT NOT NULL DEFAULT 'queued' 
        CHECK (status IN ('queued', 'running', 'waiting', 'completed', 'failed', 'cancelled')),
    current_stage TEXT NOT NULL DEFAULT 'queued',
    progress_pct INTEGER NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
    worker_id TEXT,
    heartbeat_at TIMESTAMPTZ,
    error_message TEXT,
    error_details JSONB,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_analysis_jobs_status ON analysis_jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_analysis_jobs_worker ON analysis_jobs(worker_id, heartbeat_at);
CREATE INDEX IF NOT EXISTS idx_analysis_jobs_reclaim ON analysis_jobs(status, heartbeat_at, worker_id, attempts);

CREATE TABLE IF NOT EXISTS analysis_stages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id UUID NOT NULL REFERENCES analysis_jobs(id) ON DELETE CASCADE,
    stage_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'running', 'completed', 'failed', 'skipped')),
    start_time TIMESTAMPTZ,
    end_time TIMESTAMPTZ,
    duration_sec NUMERIC(8, 3),
    error_message TEXT,
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_analysis_stages_job ON analysis_stages(job_id, stage_name);

CREATE TABLE IF NOT EXISTS classifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    video_id UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    job_id UUID REFERENCES analysis_jobs(id) ON DELETE SET NULL,
    content_type TEXT NOT NULL,
    topic TEXT,
    hook_type TEXT,
    target_audience TEXT,
    format TEXT,
    emotional_angle TEXT,
    confidence NUMERIC(4, 3) NOT NULL,
    raw_output JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS findings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    video_id UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    job_id UUID REFERENCES analysis_jobs(id) ON DELETE SET NULL,
    platform TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('MUST_FIX', 'RECOMMENDED', 'STRATEGIC')),
    category TEXT NOT NULL CHECK (category IN ('visual', 'audio', 'brand', 'content', 'music')),
    timestamp_start NUMERIC(8, 3),
    timestamp_end NUMERIC(8, 3),
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
    sources JSONB NOT NULL DEFAULT '[]'::jsonb,
    confidence NUMERIC(4, 3) NOT NULL DEFAULT 1.0,
    rule_id TEXT,
    recommendation TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_findings_job_severity ON findings(job_id, severity);
CREATE INDEX IF NOT EXISTS idx_findings_video ON findings(video_id);

CREATE TABLE IF NOT EXISTS reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    video_id UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    job_id UUID REFERENCES analysis_jobs(id) ON DELETE SET NULL,
    platform TEXT NOT NULL,
    verdict TEXT NOT NULL CHECK (verdict IN ('READY', 'NEEDS_FIXES', 'STRATEGIC_REVIEW')),
    must_fix_count INTEGER NOT NULL DEFAULT 0,
    recommended_count INTEGER NOT NULL DEFAULT 0,
    strategic_count INTEGER NOT NULL DEFAULT 0,
    prediction_status TEXT NOT NULL DEFAULT 'UNLOCKED' 
        CHECK (prediction_status IN ('UNLOCKED', 'LOCKED_MUST_FIX', 'UNAVAILABLE')),
    executive_summary TEXT,
    full_report_json JSONB NOT NULL,
    rules_version TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reports_job_platform ON reports(job_id, platform);

CREATE TABLE IF NOT EXISTS evidence (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    video_id UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    job_id UUID REFERENCES analysis_jobs(id) ON DELETE SET NULL,
    evidence_type TEXT NOT NULL 
        CHECK (evidence_type IN ('opencv_measurement', 'gemini_observation', 'audio_lufs', 'music_fingerprint', 'judge_resolution')),
    timestamp_start NUMERIC(8, 3),
    timestamp_end NUMERIC(8, 3),
    raw_data JSONB NOT NULL,
    confidence NUMERIC(4, 3) NOT NULL DEFAULT 1.0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS analysis_artifacts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id UUID REFERENCES analysis_jobs(id) ON DELETE SET NULL,
    artifact_type TEXT NOT NULL 
        CHECK (artifact_type IN ('keyframe', 'filmstrip', 'audio_waveform', 'pdf_report', 'json_export')),
    file_path TEXT NOT NULL,
    storage_bucket TEXT NOT NULL DEFAULT 'frames',
    storage_path TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------------------
-- 3. Platform & Brand Configuration Tables
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS platforms (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    max_duration_sec INTEGER NOT NULL,
    allowed_aspect_ratios TEXT[] NOT NULL DEFAULT '{"9:16"}',
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS platform_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    platform_id TEXT NOT NULL REFERENCES platforms(id) ON DELETE CASCADE,
    rule_type TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    parameters JSONB NOT NULL DEFAULT '{}'::jsonb,
    severity TEXT NOT NULL CHECK (severity IN ('MUST_FIX', 'RECOMMENDED', 'STRATEGIC')),
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS brand_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rule_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    rule_type TEXT NOT NULL 
        CHECK (rule_type IN ('pricing', 'forbidden_claim', 'required_cta', 'logo_visibility', 'wording')),
    value JSONB NOT NULL,
    severity TEXT NOT NULL DEFAULT 'MUST_FIX' 
        CHECK (severity IN ('MUST_FIX', 'RECOMMENDED', 'STRATEGIC')),
    is_active BOOLEAN NOT NULL DEFAULT true,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value JSONB NOT NULL,
    description TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS admin_auth_rate_limits (
    client_fingerprint TEXT PRIMARY KEY CHECK (length(client_fingerprint) = 64),
    failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
    window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    blocked_until TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION record_admin_auth_attempt(p_fingerprint TEXT, p_success BOOLEAN)
RETURNS TABLE(allowed BOOLEAN, retry_after_seconds INTEGER)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
    state admin_auth_rate_limits%ROWTYPE;
    now_at TIMESTAMPTZ := clock_timestamp();
    next_attempts INTEGER;
BEGIN
    IF p_fingerprint !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid admin client fingerprint' USING ERRCODE = '22023';
    END IF;
    INSERT INTO admin_auth_rate_limits(client_fingerprint, failed_attempts, window_started_at, updated_at)
    VALUES (p_fingerprint, 0, now_at, now_at)
    ON CONFLICT (client_fingerprint) DO NOTHING;
    SELECT limits.* INTO state
    FROM admin_auth_rate_limits limits
    WHERE limits.client_fingerprint = p_fingerprint
    FOR UPDATE;

    IF state.blocked_until IS NOT NULL AND state.blocked_until > now_at THEN
        RETURN QUERY SELECT false, GREATEST(1, CEIL(EXTRACT(EPOCH FROM state.blocked_until - now_at))::INTEGER);
        RETURN;
    END IF;
    IF p_success THEN
        DELETE FROM admin_auth_rate_limits WHERE client_fingerprint = p_fingerprint;
        RETURN QUERY SELECT true, 0;
        RETURN;
    END IF;
    IF state.window_started_at <= now_at - INTERVAL '15 minutes' THEN
        state.failed_attempts := 0;
        state.window_started_at := now_at;
    END IF;
    next_attempts := state.failed_attempts + 1;
    UPDATE admin_auth_rate_limits
    SET failed_attempts = next_attempts,
        window_started_at = state.window_started_at,
        blocked_until = CASE WHEN next_attempts >= 5 THEN now_at + INTERVAL '15 minutes' ELSE NULL END,
        updated_at = now_at
    WHERE client_fingerprint = p_fingerprint;
    IF next_attempts >= 5 THEN
        RETURN QUERY SELECT false, 900;
    ELSE
        RETURN QUERY SELECT true, 0;
    END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS own_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    platform TEXT NOT NULL,
    handle TEXT NOT NULL,
    account_id TEXT,
    is_active BOOLEAN NOT NULL DEFAULT true,
    last_scraped_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(platform, handle)
);

CREATE TABLE IF NOT EXISTS competitors (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    platform TEXT NOT NULL,
    handle TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    last_scraped_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- P5 STEP 1: the brand's own website (profile_url stays the platform link).
    website_domain TEXT,
    alternate_domains JSONB NOT NULL DEFAULT '[]'::jsonb,
    -- P5.2 STEP 1: extra TikTok search keywords for this competitor (empty by default).
    search_keywords JSONB NOT NULL DEFAULT '[]'::jsonb,
    UNIQUE(platform, handle)
);

CREATE TABLE IF NOT EXISTS model_providers (
    id TEXT PRIMARY KEY,
    provider_name TEXT NOT NULL,
    role TEXT NOT NULL,
    model_id TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    priority INTEGER NOT NULL DEFAULT 1,
    cost_per_1m_input NUMERIC(8, 4) DEFAULT 0.0,
    cost_per_1m_output NUMERIC(8, 4) DEFAULT 0.0,
    config JSONB DEFAULT '{}'::jsonb
);

-- ------------------------------------------------------------------------------
-- 4. Historical Content & Competitor Intelligence
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS own_posts (
    id TEXT PRIMARY KEY,
    account_id UUID REFERENCES own_accounts(id) ON DELETE SET NULL,
    platform TEXT NOT NULL,
    post_url TEXT NOT NULL,
    posted_at TIMESTAMPTZ,
    post_date DATE,
    content_type TEXT,
    product_category TEXT,
    duration_seconds INTEGER,
    caption TEXT,
    hashtags JSONB DEFAULT '[]'::jsonb,
    views BIGINT DEFAULT 0,
    likes BIGINT DEFAULT 0,
    comments BIGINT DEFAULT 0,
    shares BIGINT DEFAULT 0,
    saves BIGINT DEFAULT 0,
    engagement_rate NUMERIC(6, 4) DEFAULT 0.0,
    raw_json JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_own_posts_platform_date ON own_posts(platform, posted_at);
CREATE INDEX IF NOT EXISTS idx_own_posts_cat_type ON own_posts(platform, content_type, product_category);
CREATE INDEX IF NOT EXISTS idx_own_posts_duration ON own_posts(duration_seconds);

CREATE TABLE IF NOT EXISTS competitor_posts (
    id TEXT PRIMARY KEY,
    competitor_name TEXT NOT NULL,
    platform TEXT NOT NULL,
    post_url TEXT NOT NULL,
    post_date DATE,
    posted_at TIMESTAMPTZ,
    content_type TEXT,
    product_category TEXT,
    duration_seconds INTEGER,
    caption TEXT,
    hashtags JSONB DEFAULT '[]'::jsonb,
    thumbnail_url TEXT,
    media_urls JSONB DEFAULT '[]'::jsonb,
    media_type TEXT,
    preview_cache_key TEXT,
    preview_cache_url TEXT,
    views BIGINT DEFAULT 0,
    likes BIGINT DEFAULT 0,
    comments BIGINT DEFAULT 0,
    shares BIGINT DEFAULT 0,
    saves BIGINT DEFAULT 0,
    engagement_rate NUMERIC(6, 4) DEFAULT 0.0,
    raw_json JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_competitor_posts_platform_comp ON competitor_posts(platform, competitor_name, posted_at);
CREATE INDEX IF NOT EXISTS idx_competitor_posts_cat_type ON competitor_posts(platform, content_type, product_category);
CREATE INDEX IF NOT EXISTS idx_competitor_posts_duration ON competitor_posts(duration_seconds);

CREATE TABLE IF NOT EXISTS presenter_clusters (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    cluster_label TEXT NOT NULL UNIQUE,
    sample_count INTEGER NOT NULL DEFAULT 0,
    avg_views BIGINT DEFAULT 0,
    median_views BIGINT DEFAULT 0,
    avg_engagement NUMERIC(6, 4) DEFAULT 0.0,
    best_formats JSONB DEFAULT '[]'::jsonb,
    confidence NUMERIC(4, 3) NOT NULL DEFAULT 0.5,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS presenter_operations (
    operation_key TEXT PRIMARY KEY,
    presenter_cluster_id UUID NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'recoverable_error')),
    sample_counted BOOLEAN NOT NULL DEFAULT false,
    error_code TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION record_presenter_match(p_operation_key TEXT, p_cluster_id UUID)
RETURNS SETOF presenter_clusters
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
    inserted_count INTEGER;
    existing_operation presenter_operations%ROWTYPE;
BEGIN
    INSERT INTO presenter_operations (operation_key, presenter_cluster_id, status, sample_counted)
    VALUES (p_operation_key, p_cluster_id, 'completed', true)
    ON CONFLICT (operation_key) DO NOTHING;
    GET DIAGNOSTICS inserted_count = ROW_COUNT;
    IF inserted_count = 1 THEN
        UPDATE presenter_clusters SET sample_count = sample_count + 1, updated_at = NOW()
        WHERE id = p_cluster_id;
        IF NOT FOUND THEN
            INSERT INTO presenter_clusters (id, cluster_label, sample_count, confidence)
            VALUES (p_cluster_id, 'talent_' || replace(p_cluster_id::text, '-', ''), 1, 0.5)
            ON CONFLICT (id) DO NOTHING;
            UPDATE presenter_operations SET status = 'completed', error_code = NULL, updated_at = NOW()
            WHERE operation_key = p_operation_key;
        END IF;
    ELSE
        SELECT operation.* INTO existing_operation
        FROM presenter_operations operation
        WHERE operation.operation_key = p_operation_key
        FOR UPDATE;
        IF existing_operation.presenter_cluster_id <> p_cluster_id THEN
            RAISE EXCEPTION 'presenter operation cluster mismatch' USING ERRCODE = '22023';
        END IF;
        INSERT INTO presenter_clusters (id, cluster_label, sample_count, confidence)
        SELECT p_cluster_id, 'talent_' || replace(p_cluster_id::text, '-', ''), 1, 0.5
        WHERE existing_operation.status IN ('pending', 'recoverable_error')
        ON CONFLICT (id) DO NOTHING;
        UPDATE presenter_operations
        SET status = 'completed', sample_counted = true, error_code = NULL, updated_at = NOW()
        WHERE operation_key = p_operation_key AND presenter_cluster_id = p_cluster_id
          AND status IN ('pending', 'recoverable_error');
    END IF;
    RETURN QUERY
    SELECT cluster.* FROM presenter_clusters cluster
    JOIN presenter_operations operation ON operation.presenter_cluster_id = cluster.id
    WHERE operation.operation_key = p_operation_key AND operation.status = 'completed';
END;
$$;

CREATE OR REPLACE FUNCTION complete_presenter_registration(p_operation_key TEXT, p_cluster_id UUID)
RETURNS SETOF presenter_clusters
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
    existing_operation presenter_operations%ROWTYPE;
BEGIN
    SELECT operation.* INTO existing_operation
    FROM presenter_operations operation
    WHERE operation.operation_key = p_operation_key
    FOR UPDATE;
    IF NOT FOUND OR existing_operation.presenter_cluster_id <> p_cluster_id THEN
        RAISE EXCEPTION 'presenter registration intent missing or mismatched' USING ERRCODE = '22023';
    END IF;
    IF existing_operation.status <> 'completed' THEN
        INSERT INTO presenter_clusters (id, cluster_label, sample_count, confidence)
        VALUES (p_cluster_id, 'talent_' || replace(p_cluster_id::text, '-', ''), 1, 0.75)
        ON CONFLICT (id) DO NOTHING;
        UPDATE presenter_operations
        SET status = 'completed', sample_counted = true, error_code = NULL, updated_at = NOW()
        WHERE operation_key = p_operation_key;
    END IF;
    RETURN QUERY SELECT cluster.* FROM presenter_clusters cluster WHERE cluster.id = p_cluster_id;
END;
$$;

CREATE TABLE IF NOT EXISTS content_features (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    post_id TEXT NOT NULL,
    post_type TEXT NOT NULL CHECK (post_type IN ('own', 'competitor', 'analyzed_video')),
    content_sha256 TEXT,
    features JSONB NOT NULL DEFAULT '{}'::jsonb,
    novelty_score NUMERIC(5, 2),
    repetition_risk TEXT CHECK (repetition_risk IN ('LOW', 'MODERATE', 'HIGH')),
    presenter_cluster_id UUID REFERENCES presenter_clusters(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_content_features_lookup ON content_features(post_id, post_type);
CREATE INDEX IF NOT EXISTS idx_content_features_sha256 ON content_features(content_sha256);

CREATE TABLE IF NOT EXISTS content_embeddings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    post_id TEXT NOT NULL,
    post_type TEXT NOT NULL CHECK (post_type IN ('own', 'competitor', 'analyzed_video')),
    embedding_type TEXT NOT NULL CHECK (embedding_type IN ('semantic_text', 'visual_dhash', 'multimodal_composite')),
    embedding vector(768),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_content_embeddings_lookup ON content_embeddings(post_id, post_type);

-- ------------------------------------------------------------------------------
-- 5. Prediction Engine & Calibration Tables (Master Spec §15, §16, §17, §18)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS prediction_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    video_id UUID REFERENCES videos(id) ON DELETE CASCADE,
    job_id UUID REFERENCES analysis_jobs(id) ON DELETE SET NULL,
    platform TEXT NOT NULL,
    run_type TEXT NOT NULL DEFAULT 'automated_post_qc' 
        CHECK (run_type IN ('automated_post_qc', 'what_if_scenario', 'what_if_preproduction')),
    scenario_name TEXT,
    scenario_params JSONB DEFAULT '{}'::jsonb,
    presenter_spread_multiplier NUMERIC(4, 2),
    is_new_presenter BOOLEAN,
    calibration_factor NUMERIC(4, 3) DEFAULT 1.000,
    content_type TEXT,
    product_category TEXT,
    timing_score NUMERIC(4, 3) DEFAULT 1.000,
    published_post_url TEXT,
    published_platform_post_id TEXT,
    published_at TIMESTAMPTZ,
    post_linked_at TIMESTAMPTZ,
    is_link_locked BOOLEAN DEFAULT false,
    link_generation INTEGER NOT NULL DEFAULT 0,
    is_test BOOLEAN NOT NULL DEFAULT false,
    test_batch_id UUID,
    status TEXT NOT NULL DEFAULT 'completed',
    p25_views BIGINT NOT NULL,
    p50_views BIGINT NOT NULL,
    p75_views BIGINT NOT NULL,
    confidence_score NUMERIC(4, 3) NOT NULL,
    confidence_range_width NUMERIC(12, 2),
    benchmark_own BIGINT,
    benchmark_competitor BIGINT,
    explanation_text TEXT,
    novelty_penalty_applied BOOLEAN DEFAULT false,
    presenter_adjustment_applied BOOLEAN DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_prediction_runs_link_active 
    ON prediction_runs(is_link_locked, run_type, published_at);
CREATE INDEX IF NOT EXISTS idx_prediction_runs_run_type 
    ON prediction_runs(run_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_prediction_runs_job_id 
    ON prediction_runs(job_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_prediction_runs_automated_job_platform
    ON prediction_runs(job_id, platform)
    WHERE run_type = 'automated_post_qc' AND job_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS prediction_features (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    prediction_run_id UUID NOT NULL REFERENCES prediction_runs(id) ON DELETE CASCADE,
    feature_name TEXT NOT NULL,
    feature_value NUMERIC(10, 4) NOT NULL,
    weight NUMERIC(6, 4) NOT NULL,
    impact_description TEXT
);

CREATE TABLE IF NOT EXISTS prediction_comparables (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    prediction_run_id UUID NOT NULL REFERENCES prediction_runs(id) ON DELETE CASCADE,
    comparable_post_id TEXT NOT NULL,
    post_type TEXT NOT NULL CHECK (post_type IN ('own', 'competitor')),
    similarity_score NUMERIC(4, 3) NOT NULL,
    contribution_weight NUMERIC(4, 3) NOT NULL
);

CREATE TABLE IF NOT EXISTS prediction_actuals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    prediction_run_id UUID NOT NULL REFERENCES prediction_runs(id) ON DELETE CASCADE,
    link_generation INTEGER NOT NULL DEFAULT 0,
    checkpoint TEXT NOT NULL CHECK (checkpoint IN ('24h', '72h', '7d', '30d')),
    status TEXT NOT NULL DEFAULT 'legacy_unverified',
    job_id UUID,
    due_at TIMESTAMPTZ,
    request_started_at TIMESTAMPTZ,
    observed_at TIMESTAMPTZ,
    observed_age_hours NUMERIC(10, 3),
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    actual_views BIGINT NOT NULL DEFAULT 0,
    actual_likes BIGINT NOT NULL DEFAULT 0,
    actual_comments BIGINT NOT NULL DEFAULT 0,
    actual_shares BIGINT NOT NULL DEFAULT 0,
    actual_saves BIGINT NOT NULL DEFAULT 0,
    actual_engagement_rate NUMERIC(6, 4) DEFAULT 0.0,
    within_predicted_range BOOLEAN,
    error_pct NUMERIC(6, 2)
);

CREATE INDEX IF NOT EXISTS idx_prediction_actuals_checkpoint ON prediction_actuals(prediction_run_id, checkpoint);
CREATE UNIQUE INDEX IF NOT EXISTS uq_prediction_actuals_run_gen_checkpoint
    ON prediction_actuals(prediction_run_id, link_generation, checkpoint);
CREATE UNIQUE INDEX IF NOT EXISTS uq_prediction_actuals_job_id
    ON prediction_actuals(job_id)
    WHERE job_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS prediction_checkpoint_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    prediction_run_id UUID NOT NULL REFERENCES prediction_runs(id) ON DELETE CASCADE,
    link_generation INTEGER NOT NULL CHECK (link_generation > 0),
    checkpoint TEXT NOT NULL CHECK (checkpoint IN ('24h', '72h', '7d', '30d')),
    published_post_url TEXT NOT NULL,
    platform TEXT NOT NULL,
    published_at TIMESTAMPTZ NOT NULL,
    due_at TIMESTAMPTZ NOT NULL,
    grace_ends_at TIMESTAMPTZ NOT NULL,
    late_ends_at TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'retry', 'running', 'succeeded', 'failed', 'missed', 'cancelled', 'unsupported')
    ),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 5),
    next_attempt_at TIMESTAMPTZ,
    catch_up BOOLEAN NOT NULL DEFAULT false,
    lease_token UUID,
    worker_id TEXT,
    locked_until TIMESTAMPTZ,
    request_started_at TIMESTAMPTZ,
    observed_at TIMESTAMPTZ,
    last_error_code TEXT,
    last_error_message TEXT,
    apify_run_id TEXT,
    apify_cost_usd NUMERIC(10, 6),
    attempt_log JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_prediction_checkpoint_jobs_run_gen_cp UNIQUE (prediction_run_id, link_generation, checkpoint)
);

CREATE INDEX IF NOT EXISTS idx_prediction_checkpoint_jobs_claimable
    ON prediction_checkpoint_jobs (status, due_at, next_attempt_at)
    WHERE status IN ('pending', 'retry');
CREATE INDEX IF NOT EXISTS idx_prediction_checkpoint_jobs_running_lease
    ON prediction_checkpoint_jobs (locked_until)
    WHERE status = 'running';
CREATE INDEX IF NOT EXISTS idx_prediction_checkpoint_jobs_run_gen
    ON prediction_checkpoint_jobs (prediction_run_id, link_generation);

ALTER TABLE prediction_checkpoint_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE prediction_checkpoint_jobs FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE prediction_checkpoint_jobs TO service_role;

CREATE OR REPLACE FUNCTION unlink_prediction_post(
    p_prediction_run_id UUID,
    p_delete_actuals BOOLEAN DEFAULT false
)
RETURNS TABLE (
    prediction_run_id UUID,
    previous_url TEXT,
    previous_linked_at TIMESTAMPTZ,
    actuals_deleted BIGINT
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
    previous prediction_runs%ROWTYPE;
    deleted_count BIGINT := 0;
BEGIN
    SELECT run.* INTO previous
    FROM prediction_runs run
    WHERE run.id = p_prediction_run_id
    FOR UPDATE;
    IF NOT FOUND THEN RETURN; END IF;

    UPDATE prediction_runs
    SET published_post_url = NULL,
        published_platform_post_id = NULL,
        published_at = NULL,
        post_linked_at = NULL,
        is_link_locked = false
    WHERE id = p_prediction_run_id;

    IF p_delete_actuals THEN
        DELETE FROM prediction_actuals
        WHERE prediction_actuals.prediction_run_id = p_prediction_run_id;
        GET DIAGNOSTICS deleted_count = ROW_COUNT;
    END IF;

    RETURN QUERY SELECT previous.id, previous.published_post_url, previous.post_linked_at, deleted_count;
END;
$$;

CREATE TABLE IF NOT EXISTS prediction_calibration (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    platform TEXT NOT NULL,
    content_type TEXT NOT NULL,
    product_category TEXT NOT NULL DEFAULT '__ALL__',
    sample_count INTEGER NOT NULL DEFAULT 0,
    mean_absolute_percentage_error NUMERIC(6, 2),
    median_error NUMERIC(6, 2),
    underprediction_rate NUMERIC(5, 2),
    overprediction_rate NUMERIC(5, 2),
    calibration_factor NUMERIC(4, 3) DEFAULT 1.000,
    calibration_weights JSONB DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_prediction_calibration_cascade UNIQUE(platform, content_type, product_category)
);

-- ------------------------------------------------------------------------------
-- 6. Observability, Cost & Audit Tables
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS usage_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id UUID REFERENCES analysis_jobs(id) ON DELETE SET NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    input_tokens INTEGER DEFAULT 0,
    output_tokens INTEGER DEFAULT 0,
    frames_processed INTEGER DEFAULT 0,
    audio_sec NUMERIC(8, 2) DEFAULT 0.0,
    estimated_cost_usd NUMERIC(8, 6) NOT NULL DEFAULT 0.0,
    timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_usage_events_job ON usage_events(job_id);

CREATE TABLE IF NOT EXISTS error_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id UUID REFERENCES analysis_jobs(id) ON DELETE SET NULL,
    stage TEXT,
    error_code TEXT,
    error_message TEXT NOT NULL,
    stack_trace TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS config_change_audit (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    changed_by TEXT DEFAULT 'system',
    table_name TEXT NOT NULL,
    record_id TEXT NOT NULL,
    old_val JSONB,
    new_val JSONB,
    timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------------------
-- 7. Seed Initial Baseline Configuration
-- ------------------------------------------------------------------------------

INSERT INTO platforms (id, name, slug, max_duration_sec, allowed_aspect_ratios)
VALUES
    ('tiktok', 'TikTok', 'tiktok', 60, '{"9:16"}'),
    ('instagram', 'Instagram Reels', 'instagram', 90, '{"9:16"}'),
    ('facebook', 'Facebook Reels', 'facebook', 60, '{"9:16"}'),
    ('youtube', 'YouTube Shorts', 'youtube', 60, '{"9:16"}')
ON CONFLICT (id) DO NOTHING;

INSERT INTO model_providers (id, provider_name, role, model_id, is_active, priority, cost_per_1m_input, cost_per_1m_output)
VALUES
    ('gemini-multimodal', 'Google AI Studio', 'multimodal_vision', 'gemini-3.7-flash', true, 1, 0.1000, 0.4000),
    ('groq-whisper', 'Groq', 'transcription', 'whisper-large-v3', true, 1, 0.0000, 0.0000),
    ('acrcloud', 'ACRCloud', 'music_recognition', 'fingerprint_v1', true, 1, 0.0000, 0.0000),
    ('songfinder', 'RapidAPI SongFinder', 'music_fallback', 'songfinder_v1', true, 2, 0.0000, 0.0000)
ON CONFLICT (id) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 8. Competitor Intelligence & Scraping Runs
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS scraper_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    platform TEXT NOT NULL,
    run_type TEXT NOT NULL,
    source TEXT,
    worker_id TEXT,
    posts_added INT DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'success',
    error_msg TEXT,
    started_at TIMESTAMPTZ DEFAULT now(),
    finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_scraper_runs_reaper ON scraper_runs(status, started_at, worker_id);

CREATE TABLE IF NOT EXISTS own_account_config (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    platform TEXT NOT NULL UNIQUE,
    handle TEXT,
    updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS competitor_account_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scraper_run_id UUID NOT NULL REFERENCES scraper_runs(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    competitor_name TEXT NOT NULL,
    followers_count INT,
    following_count INT,
    post_count INT,
    total_likes INT,
    total_comments INT,
    avg_engagement_rate NUMERIC(8,6),
    top_hashtags JSONB,
    analyzed_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS own_account_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scraper_run_id UUID NOT NULL REFERENCES scraper_runs(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    account_handle TEXT NOT NULL,
    followers_count INT,
    following_count INT,
    post_count INT,
    total_likes INT,
    total_comments INT,
    avg_engagement_rate NUMERIC(8,6),
    top_hashtags JSONB,
    analyzed_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS competitor_analyses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scraper_run_id UUID NOT NULL REFERENCES scraper_runs(id) ON DELETE CASCADE,
    executive_summary TEXT,
    full_analysis TEXT,
    generated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS presenter_performance (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    cluster_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    content_type TEXT,
    video_count INT DEFAULT 0,
    avg_views INT DEFAULT 0,
    median_views INT DEFAULT 0,
    avg_engagement_rate NUMERIC(6,4) DEFAULT 0,
    updated_at TIMESTAMPTZ DEFAULT now()
);

-- ------------------------------------------------------------------------------
-- 9. Competitor Ad Monitoring (Phase 13)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS competitor_ads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    competitor_name TEXT NOT NULL,
    platform TEXT NOT NULL CHECK (platform IN ('meta', 'tiktok', 'google')),
    ad_archive_id TEXT,
    source TEXT NOT NULL CHECK (source IN ('meta_ad_library', 'tiktok_eu_library', 'tiktok_creative_center', 'tiktok_spark', 'google_ads_transparency')),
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
    captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_competitor_ads_lookup ON competitor_ads(competitor_name, platform, is_active);
CREATE INDEX IF NOT EXISTS idx_competitor_ads_captured ON competitor_ads(captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_competitor_ads_last_seen ON competitor_ads(last_seen_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_competitor_ads_platform_archive ON competitor_ads(platform, ad_archive_id);

CREATE OR REPLACE FUNCTION apply_competitor_ad_identity_backfill(p_mappings JSONB)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
    item JSONB;
    affected INTEGER;
    applied_count INTEGER := 0;
    row_uuid UUID;
    old_identity TEXT;
    new_identity TEXT;
BEGIN
    IF jsonb_typeof(p_mappings) <> 'array' THEN
        RAISE EXCEPTION 'backfill mappings must be a JSON array' USING ERRCODE = '22023';
    END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(p_mappings) LOOP
        row_uuid := (item->>'row_id')::UUID;
        old_identity := NULLIF(item->>'old_identity', '');
        new_identity := NULLIF(item->>'new_identity', '');
        IF new_identity IS NULL THEN
            RAISE EXCEPTION 'backfill mapping has an empty new identity' USING ERRCODE = '22023';
        END IF;
        UPDATE competitor_ads
        SET ad_archive_id = new_identity
        WHERE id = row_uuid
          AND lower(trim(competitor_name)) = item->>'competitor_name'
          AND lower(trim(platform)) = item->>'platform'
          AND ad_archive_id IS NOT DISTINCT FROM old_identity;
        GET DIAGNOSTICS affected = ROW_COUNT;
        IF affected <> 1 THEN
            RAISE EXCEPTION 'backfill compare-and-swap failed for row %', row_uuid
                USING ERRCODE = '40001';
        END IF;
        applied_count := applied_count + 1;
    END LOOP;
    RETURN applied_count;
END;
$$;

-- ------------------------------------------------------------------------------
-- 10. Atomic Worker Job Claim Function (FOR UPDATE SKIP LOCKED)
-- ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION claim_next_processing_job(p_worker_id TEXT)
RETURNS SETOF analysis_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_job analysis_jobs;
BEGIN
    IF EXISTS (
        SELECT 1 FROM settings
        WHERE key='__system_deploy_paused'
          AND (value='true'::jsonb OR value->>'paused'='true')
    ) THEN
        RETURN;
    END IF;
    SELECT * INTO v_job
    FROM analysis_jobs
    WHERE status = 'queued'
    ORDER BY created_at ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF FOUND THEN
        RETURN QUERY UPDATE analysis_jobs
        SET status = 'running',
            worker_id = p_worker_id,
            started_at = COALESCE(started_at, NOW()),
            heartbeat_at = NOW(),
            current_stage = 'claimed',
            progress_pct = 5,
            updated_at = NOW()
        WHERE id = v_job.id AND status='queued'
          AND NOT EXISTS (
              SELECT 1 FROM settings
              WHERE key='__system_deploy_paused'
                AND (value='true'::jsonb OR value->>'paused'='true')
          )
        RETURNING *;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION cancel_analysis_job(p_job_id UUID)
RETURNS SETOF analysis_jobs
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    UPDATE analysis_jobs
    SET status = 'cancelled', current_stage = 'cancelled',
        error_message = 'Cancelled by user', completed_at = NOW(), updated_at = NOW()
    WHERE id = p_job_id AND status IN ('queued', 'running', 'waiting')
    RETURNING *;
$$;

CREATE OR REPLACE FUNCTION claim_next_scraper_run(p_worker_id TEXT)
RETURNS SETOF scraper_runs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_run scraper_runs;
BEGIN
    IF EXISTS (
        SELECT 1 FROM settings
        WHERE key='__system_deploy_paused'
          AND (value='true'::jsonb OR value->>'paused'='true')
    ) THEN
        RETURN;
    END IF;
    SELECT * INTO v_run FROM scraper_runs
    WHERE status='queued' ORDER BY started_at ASC NULLS FIRST, id ASC
    LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF FOUND THEN
        RETURN QUERY UPDATE scraper_runs
        SET status='running', started_at=NOW(), worker_id=p_worker_id
        WHERE id=v_run.id AND status='queued'
          AND NOT EXISTS (
              SELECT 1 FROM settings
              WHERE key='__system_deploy_paused'
                AND (value='true'::jsonb OR value->>'paused'='true')
          )
        RETURNING *;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION begin_reclaim_processing_job(p_job_id UUID, p_old_worker_id TEXT, p_old_attempts INTEGER, p_recovery_worker_id TEXT)
RETURNS SETOF analysis_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    RETURN QUERY UPDATE analysis_jobs SET status='waiting', current_stage='reclaim_cleanup', progress_pct=0,
        attempts=attempts+1, worker_id=p_recovery_worker_id, heartbeat_at=now(), completed_at=NULL, updated_at=now()
    WHERE id=p_job_id AND status='running' AND worker_id=p_old_worker_id AND attempts=p_old_attempts AND attempts<3 RETURNING *;
END; $$;

CREATE OR REPLACE FUNCTION adopt_waiting_reclaim(p_job_id UUID, p_old_worker_id TEXT, p_attempts INTEGER, p_recovery_worker_id TEXT)
RETURNS SETOF analysis_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    RETURN QUERY UPDATE analysis_jobs SET worker_id=p_recovery_worker_id, heartbeat_at=now(), updated_at=now()
    WHERE id=p_job_id AND status='waiting' AND current_stage='reclaim_cleanup'
      AND worker_id=p_old_worker_id AND attempts=p_attempts RETURNING *;
END; $$;

CREATE OR REPLACE FUNCTION finish_reclaim_processing_job(p_job_id UUID, p_recovery_worker_id TEXT, p_attempts INTEGER)
RETURNS SETOF analysis_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    RETURN QUERY UPDATE analysis_jobs
    SET status=CASE WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,
        current_stage=CASE WHEN attempts>=3 THEN 'failed' ELSE 'queued' END, progress_pct=0,
        error_message=CASE WHEN attempts>=3 THEN 'Maximum recovery attempts reached' ELSE NULL END,
        completed_at=CASE WHEN attempts>=3 THEN now() ELSE NULL END,
        worker_id=NULL, heartbeat_at=NULL, updated_at=now()
    WHERE id=p_job_id AND status='waiting' AND current_stage='reclaim_cleanup'
      AND worker_id=p_recovery_worker_id AND attempts=p_attempts RETURNING *;
END; $$;

-- ------------------------------------------------------------------------------
-- 11. Permissions & Grants for Supabase API Roles
-- ------------------------------------------------------------------------------

GRANT USAGE ON SCHEMA public TO postgres, service_role;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO postgres, service_role;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO postgres, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO postgres, service_role;

DO $defaults$ DECLARE owner_name TEXT; BEGIN
  FOR owner_name IN
    SELECT DISTINCT pg_get_userbyid(c.relowner) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
    UNION SELECT DISTINCT pg_get_userbyid(p.proowner) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
    UNION SELECT DISTINCT pg_get_userbyid(d.defaclrole) FROM pg_default_acl d JOIN pg_namespace n ON n.oid=d.defaclnamespace WHERE n.nspname='public'
    UNION SELECT current_user
  LOOP
    IF pg_has_role(current_user, owner_name, 'MEMBER') THEN
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated', owner_name);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated', owner_name);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated', owner_name);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT ALL ON TABLES TO service_role', owner_name);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role', owner_name);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role', owner_name);
    END IF;
  END LOOP;
END $defaults$;

DO $enable_rls$ DECLARE r RECORD; BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname='public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.tablename);
  END LOOP;
END $enable_rls$;

-- ------------------------------------------------------------------------------
-- 12. Created-by attribution (P1.2)
-- ------------------------------------------------------------------------------
-- Idempotent additions so this file can be re-applied to an existing database.
-- The values are written server-side from the Supabase Auth session only.
ALTER TABLE analysis_jobs ADD COLUMN IF NOT EXISTS created_by UUID;
ALTER TABLE analysis_jobs ADD COLUMN IF NOT EXISTS created_by_email TEXT;

-- ------------------------------------------------------------------------------
-- 13. Degraded report status (P3.2 STEP 3)
-- ------------------------------------------------------------------------------
-- A stage can fail while the analysis still produces a report; the report is then
-- "degraded" instead of "completed". analysis_jobs.status stays completed because
-- its CHECK constraint only allows queued/running/waiting/completed/failed/cancelled.
ALTER TABLE reports ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'completed';

-- ------------------------------------------------------------------------------
-- 14. PDF export key (P4.3)
-- ------------------------------------------------------------------------------
-- The worker writes the rendered PDF to object storage at reports/<video_id>.pdf
-- and stores that key here; the frontend asks for a presigned GET URL. NULL means
-- the PDF was not generated (an old report, or a "pdf_unavailable" warning).
ALTER TABLE reports ADD COLUMN IF NOT EXISTS pdf_key TEXT;

-- ------------------------------------------------------------------------------
-- 15. Usage stage tag (P4.1)
-- ------------------------------------------------------------------------------
-- Which caller spent the tokens, for example "ads_report". The video stages leave
-- it NULL (their job_id identifies them). Additive and idempotent.
ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS stage TEXT;

-- ------------------------------------------------------------------------------
-- 16. Verified competitor links (P4.1 STEP 2)
-- ------------------------------------------------------------------------------
-- The profile link the user saved per platform row, the Facebook page id used to
-- query the Meta ad library, and verified_at: set ONLY after a scrape of that link
-- actually returned that profile/page (never when the user types).
ALTER TABLE competitors ADD COLUMN IF NOT EXISTS profile_url TEXT;
ALTER TABLE competitors ADD COLUMN IF NOT EXISTS facebook_page_id TEXT;
ALTER TABLE competitors ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_competitors_profile_url ON competitors(profile_url);

-- Migrate the Facebook URLs that lived in the settings key "facebook_urls" (and in
-- the older competitors.facebook_url column when the live database still has it)
-- into profile_url. Idempotent, additive, and the old setting stays readable.
DO $migrate_fb_links$ DECLARE payload JSONB; entry RECORD; BEGIN
  SELECT value INTO payload FROM settings WHERE key = 'facebook_urls';
  IF payload IS NOT NULL AND jsonb_typeof(payload) = 'object' THEN
    FOR entry IN SELECT key AS name, value #>> '{}' AS url FROM jsonb_each(payload) LOOP
      IF coalesce(entry.url, '') <> '' THEN
        UPDATE competitors
        SET profile_url = entry.url
        WHERE platform = 'facebook'
          AND lower(trim(name)) = lower(trim(entry.name))
          AND (profile_url IS NULL OR profile_url = '');
      END IF;
    END LOOP;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'competitors' AND column_name = 'facebook_url'
  ) THEN
    EXECUTE 'UPDATE competitors SET profile_url = facebook_url '
         || 'WHERE platform = ''facebook'' '
         || 'AND (profile_url IS NULL OR profile_url = '''') '
         || 'AND coalesce(facebook_url, '''') <> ''''';
  END IF;
END $migrate_fb_links$;

-- ------------------------------------------------------------------------------
-- 17. Ad + profile snapshots (P4.1 STEP 3/4)
-- ------------------------------------------------------------------------------
-- Every capture appends one snapshot row per kept ad and one per platform, so A2
-- can show progression between two of our own checks (10 likes yesterday, 100
-- today). competitor_ads keeps ONE row per (platform, ad_archive_id) forever; the
-- complete actor item and the normalised numbers live next to it.
ALTER TABLE competitor_ads ADD COLUMN IF NOT EXISTS metrics JSONB;
ALTER TABLE competitor_ads ADD COLUMN IF NOT EXISTS raw_json JSONB;

CREATE TABLE IF NOT EXISTS competitor_ad_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ad_id UUID NOT NULL REFERENCES competitor_ads(id) ON DELETE CASCADE,
    capture_id UUID NOT NULL,
    captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    is_active BOOLEAN,
    metrics JSONB,
    raw_json JSONB
);
CREATE INDEX IF NOT EXISTS idx_competitor_ad_snapshots_ad
    ON competitor_ad_snapshots(ad_id, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_competitor_ad_snapshots_capture
    ON competitor_ad_snapshots(capture_id);

CREATE TABLE IF NOT EXISTS competitor_profile_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    competitor_id UUID NOT NULL REFERENCES competitors(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    capture_id UUID NOT NULL,
    captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    followers INT,
    following INT,
    posts_count INT,
    likes_total INT,
    raw_json JSONB
);
CREATE INDEX IF NOT EXISTS idx_competitor_profile_snapshots_competitor
    ON competitor_profile_snapshots(competitor_id, platform, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_competitor_profile_snapshots_capture
    ON competitor_profile_snapshots(capture_id);

-- These two tables are created after section 11, so RLS and the grants are set
-- here explicitly (idempotent: re-running the file keeps them locked down).
ALTER TABLE competitor_ad_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE competitor_profile_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON competitor_ad_snapshots FROM PUBLIC, anon, authenticated;
REVOKE ALL ON competitor_profile_snapshots FROM PUBLIC, anon, authenticated;
GRANT ALL ON competitor_ad_snapshots TO postgres, service_role;
GRANT ALL ON competitor_profile_snapshots TO postgres, service_role;

-- ------------------------------------------------------------------------------
-- 18. Competitor progress checks and reports (P4.1 A2)
-- ------------------------------------------------------------------------------
-- One row per "Check progress" click: the job, its per-competitor result and cost.
-- The report stores the code-computed facts and the (optional) AI verdict, keyed by
-- facts_hash so a re-click with no new data reuses the verdict instead of calling.
CREATE TABLE IF NOT EXISTS competitor_check_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'completed', 'failed', 'refused')),
    requested_by TEXT,
    competitor_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    per_competitor_results JSONB NOT NULL DEFAULT '[]'::jsonb,
    cost_usd NUMERIC(10, 6),
    error_message TEXT
);
CREATE INDEX IF NOT EXISTS idx_competitor_check_runs_started
    ON competitor_check_runs(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_competitor_check_runs_status
    ON competitor_check_runs(status, started_at DESC);

CREATE TABLE IF NOT EXISTS competitor_reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    check_run_id UUID REFERENCES competitor_check_runs(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    facts_json JSONB NOT NULL,
    verdict_json JSONB,
    facts_hash TEXT NOT NULL,
    model TEXT,
    status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'ai_unavailable')),
    pdf_key TEXT
);
CREATE INDEX IF NOT EXISTS idx_competitor_reports_created
    ON competitor_reports(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_competitor_reports_hash
    ON competitor_reports(facts_hash);

ALTER TABLE competitor_check_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE competitor_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON competitor_check_runs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON competitor_reports FROM PUBLIC, anon, authenticated;
GRANT ALL ON competitor_check_runs TO postgres, service_role;
GRANT ALL ON competitor_reports TO postgres, service_role;

-- ------------------------------------------------------------------------------
-- 19. Ads per competitor chosen at click time (P4.1 A2 follow-up)
-- ------------------------------------------------------------------------------
-- "Check progress" lets the user pick how many of each competitor's newest ads a
-- check keeps (1-10, default 2). The value is stored on the run and on every snapshot
-- row that run wrote, so history shows what limit was used and the progress engine
-- can compare two captures that used different limits without inventing a rotation.
-- Additive and idempotent; existing rows keep NULL ("limit not recorded").
ALTER TABLE competitor_check_runs ADD COLUMN IF NOT EXISTS ads_per_competitor INT;
ALTER TABLE competitor_ad_snapshots ADD COLUMN IF NOT EXISTS ads_per_competitor INT;
ALTER TABLE competitor_profile_snapshots ADD COLUMN IF NOT EXISTS ads_per_competitor INT;

-- ------------------------------------------------------------------------------
-- 20. Per-target organic scan results (P6 STEP 1e)
-- ------------------------------------------------------------------------------
-- One row per competitor+platform for the last scan: posts added, posts skipped and
-- the error text, so the Organic Feed can explain an empty tab instead of guessing.
-- Additive and idempotent; older runs keep NULL ("no per-target detail recorded").
ALTER TABLE scraper_runs ADD COLUMN IF NOT EXISTS details JSONB;

-- ------------------------------------------------------------------------------
-- 21. Post media (P7 STEP 1)
-- ------------------------------------------------------------------------------
-- Additive and idempotent: the media tile needs a durable thumbnail, the ordered
-- carousel images and the media type. Existing rows keep NULL/[] until a scan or
-- `python -m db.backfill_post_media --apply` fills the empty values.
ALTER TABLE competitor_posts ADD COLUMN IF NOT EXISTS thumbnail_url TEXT;
ALTER TABLE competitor_posts ADD COLUMN IF NOT EXISTS media_urls JSONB DEFAULT '[]'::jsonb;
ALTER TABLE competitor_posts ADD COLUMN IF NOT EXISTS media_type TEXT;
ALTER TABLE competitor_posts ADD COLUMN IF NOT EXISTS preview_cache_key TEXT;
ALTER TABLE competitor_posts ADD COLUMN IF NOT EXISTS preview_cache_url TEXT;
-- P9 STEP 3a: so a failed thumbnail download is retried by the next scan/backfill and a
-- successful one is never downloaded again.
ALTER TABLE competitor_posts ADD COLUMN IF NOT EXISTS thumbnail_cache_status TEXT;
ALTER TABLE competitor_posts ADD COLUMN IF NOT EXISTS thumbnail_retry_at TIMESTAMPTZ;

-- ------------------------------------------------------------------------------
-- 22. Google Ads Transparency (P8 STEP 2b)
-- ------------------------------------------------------------------------------
-- Additive and idempotent. Existing Meta/TikTok rows and identities are untouched;
-- the unique (platform, ad_archive_id) index keeps Google's CR... creative ids stable.
ALTER TABLE competitor_ads DROP CONSTRAINT IF EXISTS competitor_ads_platform_check;
ALTER TABLE competitor_ads ADD CONSTRAINT competitor_ads_platform_check
    CHECK (platform IN ('meta', 'tiktok', 'google'));
ALTER TABLE competitor_ads DROP CONSTRAINT IF EXISTS competitor_ads_source_check;
ALTER TABLE competitor_ads ADD CONSTRAINT competitor_ads_source_check
    CHECK (source IN ('meta_ad_library', 'tiktok_eu_library', 'tiktok_creative_center', 'tiktok_spark', 'google_ads_transparency'));
ALTER TABLE competitor_ads ADD COLUMN IF NOT EXISTS headline TEXT;
ALTER TABLE competitor_ads ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE competitor_ads ADD COLUMN IF NOT EXISTS landing_url TEXT;
ALTER TABLE competitor_ads ADD COLUMN IF NOT EXISTS youtube_video_id TEXT;
ALTER TABLE competitor_ads ADD COLUMN IF NOT EXISTS youtube_duration_seconds INTEGER;
ALTER TABLE competitor_ads ADD COLUMN IF NOT EXISTS image_urls JSONB DEFAULT '[]'::jsonb;
ALTER TABLE competitor_ads ADD COLUMN IF NOT EXISTS advertiser_id TEXT;
ALTER TABLE competitor_ads ADD COLUMN IF NOT EXISTS advertiser_name TEXT;
ALTER TABLE competitor_ads ADD COLUMN IF NOT EXISTS regions JSONB DEFAULT '[]'::jsonb;
ALTER TABLE competitor_ads ADD COLUMN IF NOT EXISTS first_shown DATE;
ALTER TABLE competitor_ads ADD COLUMN IF NOT EXISTS last_shown DATE;
ALTER TABLE competitor_ads ADD COLUMN IF NOT EXISTS variations_count INTEGER;
ALTER TABLE competitor_ads ADD COLUMN IF NOT EXISTS surface TEXT;
ALTER TABLE competitor_ads ADD COLUMN IF NOT EXISTS match_method TEXT;

-- Phase C: OpenCV YuNet + SFace presenter tracking (migration 057).
CREATE TABLE IF NOT EXISTS public.presenter_people (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    label TEXT NOT NULL,
    thumbnail TEXT,
    exemplar_count INTEGER NOT NULL DEFAULT 0,
    video_count INTEGER NOT NULL DEFAULT 0,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.presenter_appearances (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    person_id UUID NOT NULL REFERENCES public.presenter_people(id) ON DELETE CASCADE,
    video_id UUID NOT NULL,
    job_id UUID NOT NULL,
    embedding vector(128) NOT NULL,
    seconds_on_screen NUMERIC,
    share_of_video NUMERIC,
    similarity NUMERIC,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (person_id, video_id)
);

CREATE INDEX IF NOT EXISTS idx_presenter_people_active_last_seen
    ON public.presenter_people (last_seen_at DESC)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_presenter_appearances_person_created
    ON public.presenter_appearances (person_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_presenter_appearances_video
    ON public.presenter_appearances (video_id);

CREATE INDEX IF NOT EXISTS idx_presenter_appearances_created
    ON public.presenter_appearances (created_at DESC);

ALTER TABLE public.presenter_people ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.presenter_appearances ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.presenter_people FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.presenter_appearances FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.presenter_people TO service_role;
GRANT ALL ON TABLE public.presenter_appearances TO service_role;

COMMIT;
