-- ==============================================================================
-- Migration 002: Intelligence & Semantic Embeddings for Cosmetics.lk Content Intelligence
-- Run against Supabase PostgreSQL
-- ==============================================================================

-- 1. Enable pgvector extension
CREATE EXTENSION IF NOT EXISTS vector;

-- 2. Content Embeddings: Semantic vector representations for novelty & similarity
CREATE TABLE IF NOT EXISTS content_embeddings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    post_id TEXT NOT NULL,
    post_type TEXT NOT NULL CHECK (post_type IN ('own', 'competitor', 'analyzed_video')),
    embedding_type TEXT NOT NULL CHECK (embedding_type IN ('semantic_text', 'visual_dhash', 'multimodal_composite')),
    embedding vector(768),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_content_embeddings_lookup ON content_embeddings(post_id, post_type);

-- 3. Duplicate Detection: Add content_sha256 to content_features
ALTER TABLE content_features ADD COLUMN IF NOT EXISTS content_sha256 TEXT;
CREATE INDEX IF NOT EXISTS idx_content_features_sha256 ON content_features(content_sha256);
