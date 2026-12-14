-- 068_trends_multi_platform.sql
-- Trends v2: platform, category and region on seeds and items, editable
-- categories, relevance + trend score columns, and per-scan view snapshots.
--
-- STRICTLY ADDITIVE and IDEMPOTENT so `python -m db.migrate --apply` accepts it:
--   * ADD COLUMN IF NOT EXISTS / CREATE ... IF NOT EXISTS only
--   * no DROP, no TRUNCATE, no ALTER COLUMN TYPE, no ADD CONSTRAINT
--   * the only UPDATE statements carry a WHERE and only fill a NULL category
--   * enumerations (platform, region) are validated in application code
-- Existing rows are never deleted. Every existing item/seed becomes platform
-- 'tiktok' through the column DEFAULT; their category stays NULL ("Not categorised")
-- until a keyword match is run with the owner's approval.
--
-- video_id stays UNIQUE and is still the key of every route. Non-TikTok ids are
-- stored as '<platform>:<id>' by the normaliser, so the old unique index cannot clash.

-- --------------------------------------------------------------------------- --
-- Seeds: platform + category + region. (term, kind) stays unique, so platforms are
-- separated by `kind`: 'search' (TikTok), 'youtube_search', 'youtube_chart'.
-- --------------------------------------------------------------------------- --
ALTER TABLE public.trend_seeds
    ADD COLUMN IF NOT EXISTS platform TEXT NOT NULL DEFAULT 'tiktok';

ALTER TABLE public.trend_seeds
    ADD COLUMN IF NOT EXISTS category TEXT;

-- 'global' | 'lk' | 'both'
ALTER TABLE public.trend_seeds
    ADD COLUMN IF NOT EXISTS region TEXT NOT NULL DEFAULT 'global';

CREATE INDEX IF NOT EXISTS trend_seeds_platform_idx
    ON public.trend_seeds (platform);

-- --------------------------------------------------------------------------- --
-- Items: platform, category, region tag, relevance and trend score.
-- --------------------------------------------------------------------------- --
ALTER TABLE public.trend_items
    ADD COLUMN IF NOT EXISTS platform TEXT NOT NULL DEFAULT 'tiktok';

ALTER TABLE public.trend_items
    ADD COLUMN IF NOT EXISTS category TEXT;

-- 'lk' when the reel is from / found for Sri Lanka, otherwise 'global'.
ALTER TABLE public.trend_items
    ADD COLUMN IF NOT EXISTS region_tag TEXT;

-- 0..1; NULL = never scored (old rows). Low scores are flagged, never dropped.
ALTER TABLE public.trend_items
    ADD COLUMN IF NOT EXISTS relevance_score NUMERIC(6, 4);

ALTER TABLE public.trend_items
    ADD COLUMN IF NOT EXISTS relevance_hits TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE public.trend_items
    ADD COLUMN IF NOT EXISTS trend_score NUMERIC(8, 4);

-- Views gained since the previous scan. NULL = no earlier snapshot (never faked).
ALTER TABLE public.trend_items
    ADD COLUMN IF NOT EXISTS velocity_views BIGINT;

CREATE INDEX IF NOT EXISTS trend_items_platform_idx
    ON public.trend_items (platform);

CREATE INDEX IF NOT EXISTS trend_items_trend_score_idx
    ON public.trend_items (trend_score DESC NULLS LAST);

-- --------------------------------------------------------------------------- --
-- Categories: editable in Settings. Keywords are stored lower-case.
-- --------------------------------------------------------------------------- --
CREATE TABLE IF NOT EXISTS public.trend_categories (
    slug             TEXT        PRIMARY KEY,
    label            TEXT        NOT NULL,
    include_keywords TEXT[]      NOT NULL DEFAULT '{}',
    exclude_keywords TEXT[]      NOT NULL DEFAULT '{}',
    is_active        BOOLEAN     NOT NULL DEFAULT TRUE,
    sort_order       INTEGER     NOT NULL DEFAULT 0,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- --------------------------------------------------------------------------- --
-- Snapshots: one row per saved item per scan, so the next scan can compute the
-- real views gained (velocity).
-- --------------------------------------------------------------------------- --
CREATE TABLE IF NOT EXISTS public.trend_item_snapshots (
    id          BIGSERIAL   PRIMARY KEY,
    video_id    TEXT        NOT NULL,
    views       BIGINT      NOT NULL DEFAULT 0,
    captured_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS trend_item_snapshots_video_idx
    ON public.trend_item_snapshots (video_id, captured_at DESC);

-- --------------------------------------------------------------------------- --
-- RLS lockdown (same shape as migration 050).
-- --------------------------------------------------------------------------- --
ALTER TABLE public.trend_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trend_item_snapshots ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.trend_categories FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.trend_item_snapshots FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.trend_categories TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.trend_item_snapshots TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.trend_item_snapshots_id_seq TO service_role;

-- --------------------------------------------------------------------------- --
-- Default categories (INSERT only, idempotent). Editable afterwards in Settings.
-- --------------------------------------------------------------------------- --
INSERT INTO public.trend_categories
    (slug, label, include_keywords, exclude_keywords, sort_order) VALUES
    ('skincare', 'Skincare',
        ARRAY['skincare','skin care','serum','moisturizer','moisturiser','sunscreen','spf','cleanser','toner','acne','glass skin','retinol','niacinamide','skin barrier'],
        ARRAY['candle','gaming'], 10),
    ('skits', 'Skits',
        ARRAY['skit','pov','when customers','customer be like','storytime','acting','comedy sketch'],
        ARRAY[]::TEXT[], 20),
    ('skincare-skits', 'Skincare skits',
        ARRAY['skincare skit','beauty skit','makeup skit','skincare meme','memecut skincare','skincare funny'],
        ARRAY[]::TEXT[], 30),
    ('workplace-retail', 'Workplace & retail',
        ARRAY['retail','retailtiktok','funnyretail','beauty advisor','makeup counter','cosmetics shop','shop assistant','cashier','store worker','work trend','office life','coworker'],
        ARRAY[]::TEXT[], 40),
    ('memes', 'Memes',
        ARRAY['meme','memecut','trend audio','trending sound','relatable'],
        ARRAY[]::TEXT[], 50),
    ('before-after', 'Before & after',
        ARRAY['before and after','before after','transformation','glow up','glowup','makeover'],
        ARRAY[]::TEXT[], 60),
    ('product-reviews', 'Product reviews',
        ARRAY['review','honest review','worth it','dupe','must have','holy grail','unboxing'],
        ARRAY[]::TEXT[], 70),
    ('hauls', 'Hauls',
        ARRAY['haul','shopping haul','sephora','beauty haul','what i bought'],
        ARRAY[]::TEXT[], 80),
    ('sri-lanka', 'Sri Lanka',
        ARRAY['sri lanka','srilanka','lanka','lk beauty','colombo','sinhala','kandy'],
        ARRAY[]::TEXT[], 90)
ON CONFLICT (slug) DO NOTHING;

-- --------------------------------------------------------------------------- --
-- Existing TikTok seeds get a category (only where it is still NULL).
-- --------------------------------------------------------------------------- --
UPDATE public.trend_seeds SET category = 'skincare-skits'
    WHERE category IS NULL AND kind = 'search'
      AND term IN ('beauty advisor skit', 'makeup counter skit');
UPDATE public.trend_seeds SET category = 'workplace-retail'
    WHERE category IS NULL AND kind = 'search'
      AND term IN ('retail worker skit beauty', 'funnyretail', 'retailtiktok beauty', 'cosmetics shop funny');
UPDATE public.trend_seeds SET category = 'memes'
    WHERE category IS NULL AND kind = 'search' AND term = 'memecut skincare';
UPDATE public.trend_seeds SET category = 'skincare'
    WHERE category IS NULL AND kind = 'search' AND term = 'skincare meme';

-- --------------------------------------------------------------------------- --
-- New default seeds (INSERT only). TikTok Sri Lanka + YouTube global/LK.
-- --------------------------------------------------------------------------- --
INSERT INTO public.trend_seeds (term, kind, is_active, platform, category, region) VALUES
    ('sri lanka skincare',        'search',         TRUE, 'tiktok',  'sri-lanka',        'lk'),
    ('lk beauty',                 'search',         TRUE, 'tiktok',  'sri-lanka',        'lk'),
    ('skincare routine',          'search',         TRUE, 'tiktok',  'skincare',         'global'),
    ('before and after skincare', 'search',         TRUE, 'tiktok',  'before-after',     'global'),
    ('sri lanka skincare',        'youtube_search', TRUE, 'youtube', 'sri-lanka',        'lk'),
    ('skincare skit',             'youtube_search', TRUE, 'youtube', 'skincare-skits',   'global'),
    ('beauty advisor skit',       'youtube_search', TRUE, 'youtube', 'skincare-skits',   'global'),
    ('retail worker skit',        'youtube_search', TRUE, 'youtube', 'workplace-retail', 'global'),
    ('26',                        'youtube_chart',  TRUE, 'youtube', 'skincare',         'both'),
    ('23',                        'youtube_chart',  TRUE, 'youtube', 'skits',            'both')
ON CONFLICT (term, kind) DO NOTHING;
