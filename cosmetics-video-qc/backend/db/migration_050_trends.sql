-- 050_trends.sql
-- Trends (TikTok viral-reel finder): seed list, scan runs, and scanned items.
--
-- STRICTLY ADDITIVE and IDEMPOTENT so `python -m db.migrate --apply` accepts it:
--   * every CREATE uses IF NOT EXISTS
--   * no DROP, no TRUNCATE, no ALTER COLUMN ... TYPE, no ADD CONSTRAINT
--   * no UPDATE/DELETE at all
--   * enumerations (status, kind, video_status) are validated in application code,
--     because the migration runner refuses ADD CONSTRAINT by design.
-- Only the three trend_* tables are created or written. No existing table is
-- referenced, altered, or read.
--
-- RLS mirrors the lockdown convention of migrations 007 and 032-049:
-- row level security on, ALL revoked from PUBLIC/anon/authenticated, and the
-- service role granted the four DML privileges it already uses everywhere else.

-- --------------------------------------------------------------------------- --
-- Seeds: the search terms a scan runs. TikTok only, no platform column by design.
-- --------------------------------------------------------------------------- --
CREATE TABLE IF NOT EXISTS public.trend_seeds (
    id          BIGSERIAL PRIMARY KEY,
    -- Normalised to lower(trim(term)) by the writer so the unique index below is
    -- a plain btree and ON CONFLICT can target it without an expression target.
    term        TEXT        NOT NULL,
    kind        TEXT        NOT NULL DEFAULT 'search',
    is_active   BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS trend_seeds_term_kind_key
    ON public.trend_seeds (term, kind);

CREATE INDEX IF NOT EXISTS trend_seeds_active_idx
    ON public.trend_seeds (is_active);

-- --------------------------------------------------------------------------- --
-- Runs: one row per manual scan. Cost is recorded from Apify usage_total_usd.
-- --------------------------------------------------------------------------- --
CREATE TABLE IF NOT EXISTS public.trend_runs (
    id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at        TIMESTAMPTZ,
    finished_at       TIMESTAMPTZ,
    -- 'queued' | 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled'
    status            TEXT        NOT NULL DEFAULT 'queued',
    seeds             TEXT[]      NOT NULL DEFAULT '{}',
    seed_count        INTEGER     NOT NULL DEFAULT 0,
    results_per_seed  INTEGER     NOT NULL DEFAULT 0,
    results_cap       INTEGER     NOT NULL DEFAULT 0,
    spend_cap_usd     NUMERIC(10, 4) NOT NULL DEFAULT 0,
    estimated_cost_usd NUMERIC(10, 4) NOT NULL DEFAULT 0,
    cost_usd          NUMERIC(12, 6),
    items_found       INTEGER     NOT NULL DEFAULT 0,
    items_kept        INTEGER     NOT NULL DEFAULT 0,
    items_excluded    INTEGER     NOT NULL DEFAULT 0,
    error_msg         TEXT,
    requested_by      TEXT
);

CREATE INDEX IF NOT EXISTS trend_runs_created_idx
    ON public.trend_runs (created_at DESC);

CREATE INDEX IF NOT EXISTS trend_runs_status_idx
    ON public.trend_runs (status);

-- --------------------------------------------------------------------------- --
-- Items: one row per TikTok video id. Numbers refresh on a re-scan; first_seen_at
-- and the shortlist state are preserved.
-- --------------------------------------------------------------------------- --
CREATE TABLE IF NOT EXISTS public.trend_items (
    id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    video_id          TEXT        NOT NULL,
    link              TEXT,
    creator_name      TEXT,
    creator_followers BIGINT,
    views             BIGINT      NOT NULL DEFAULT 0,
    likes             BIGINT      NOT NULL DEFAULT 0,
    comments          BIGINT      NOT NULL DEFAULT 0,
    shares            BIGINT      NOT NULL DEFAULT 0,
    saves             BIGINT      NOT NULL DEFAULT 0,
    length_sec        NUMERIC(10, 3),
    posted_at         TIMESTAMPTZ,
    caption           TEXT,
    language          TEXT,
    country           TEXT,
    is_ad             BOOLEAN     NOT NULL DEFAULT FALSE,
    cover_key         TEXT,
    found_by          TEXT[]      NOT NULL DEFAULT '{}',
    outlier           NUMERIC(14, 4),
    share_rate        NUMERIC(14, 8),
    -- 'new' | 'shortlisted' | 'hidden'
    status            TEXT        NOT NULL DEFAULT 'new',
    note              TEXT,
    -- 'store_skit' | 'meme_cut' | 'before_after' | 'other' | NULL
    format_tag        TEXT,
    first_seen_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- 'none' | 'saving' | 'saved' | 'failed' | 'expired'
    video_status      TEXT        NOT NULL DEFAULT 'none',
    video_key         TEXT,
    shortlisted_at    TIMESTAMPTZ,
    last_played_at    TIMESTAMPTZ,
    -- Always <= shortlisted_at + 60 days (hard cap); a play resets to now + 30 days.
    expires_at        TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS trend_items_video_id_key
    ON public.trend_items (video_id);

CREATE INDEX IF NOT EXISTS trend_items_status_idx
    ON public.trend_items (status);

CREATE INDEX IF NOT EXISTS trend_items_posted_idx
    ON public.trend_items (posted_at DESC);

CREATE INDEX IF NOT EXISTS trend_items_outlier_idx
    ON public.trend_items (outlier DESC NULLS LAST);

CREATE INDEX IF NOT EXISTS trend_items_expiry_idx
    ON public.trend_items (expires_at)
    WHERE video_status = 'saved';

-- --------------------------------------------------------------------------- --
-- RLS lockdown (same shape as 007 and 032-049).
-- --------------------------------------------------------------------------- --
ALTER TABLE public.trend_seeds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trend_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trend_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.trend_seeds FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.trend_runs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.trend_items FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.trend_seeds TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.trend_runs TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.trend_items TO service_role;

-- The BIGSERIAL sequence is owned by trend_seeds.id; the service role needs it
-- for inserts exactly as it does for every other serial table in this schema.
GRANT USAGE, SELECT ON SEQUENCE public.trend_seeds_id_seq TO service_role;

-- --------------------------------------------------------------------------- --
-- Default seeds: the eight search queries the owner chose. INSERT-only, idempotent
-- via the unique (term, kind) index, so a re-run adds nothing. No hashtags.
-- --------------------------------------------------------------------------- --
INSERT INTO public.trend_seeds (term, kind, is_active) VALUES
    ('beauty advisor skit',          'search', TRUE),
    ('makeup counter skit',          'search', TRUE),
    ('retail worker skit beauty',    'search', TRUE),
    ('funnyretail',                  'search', TRUE),
    ('retailtiktok beauty',          'search', TRUE),
    ('memecut skincare',             'search', TRUE),
    ('skincare meme',                'search', TRUE),
    ('cosmetics shop funny',         'search', TRUE)
ON CONFLICT (term, kind) DO NOTHING;
