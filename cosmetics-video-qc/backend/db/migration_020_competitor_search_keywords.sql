-- ==============================================================================
-- Migration 020 (P5.2 STEP 1): the optional per-competitor search keywords.
--
-- The automatic TikTok brand search builds its keywords from the competitors table
-- (name, TikTok handle, website domain stem). When a brand's ads use a different wording
-- ("Glow Booster Facial Kit") the media team can add extra keywords here, comma separated
-- in the Settings page. Empty by default, so nothing changes until someone fills it in.
--
-- Additive and idempotent: no existing column changes meaning and no row is rewritten.
-- ==============================================================================

ALTER TABLE competitors ADD COLUMN IF NOT EXISTS search_keywords JSONB NOT NULL DEFAULT '[]'::jsonb;
