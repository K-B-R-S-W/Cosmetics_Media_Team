-- ==============================================================================
-- Migration 001: Missing Tables for Cosmetics.lk Content Intelligence
-- Run against Supabase PostgreSQL
-- ==============================================================================

-- 1. Scraper Runs: Tracks scraper batch jobs for competitor & own account ingestion
CREATE TABLE IF NOT EXISTS scraper_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform TEXT NOT NULL,
  run_type TEXT NOT NULL,
  source TEXT,
  posts_added INT DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'success',
  error_msg TEXT,
  started_at TIMESTAMPTZ DEFAULT now(),
  finished_at TIMESTAMPTZ
);

-- 2. Own Account Configuration: Platform handles for brand accounts
CREATE TABLE IF NOT EXISTS own_account_config (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform TEXT NOT NULL UNIQUE,
  handle TEXT,
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- 3. Competitor Account Snapshots: High-level account metrics over time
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

-- 4. Own Account Snapshots: High-level brand account metrics over time
CREATE TABLE IF NOT EXISTS own_account_snapshots (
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

-- 5. Competitor Analyses: Gemini competitive summary per scrape run
CREATE TABLE IF NOT EXISTS competitor_analyses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scraper_run_id UUID NOT NULL REFERENCES scraper_runs(id) ON DELETE CASCADE,
  executive_summary TEXT,
  full_analysis TEXT,
  generated_at TIMESTAMPTZ DEFAULT now()
);

-- 6. Presenter Performance: Aggregate statistics per presenter cluster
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
