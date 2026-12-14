-- 070_trends_music.sql
-- Latest Music: trending songs (YouTube Music chart + sounds used by scanned reels),
-- a match cache so each sound is searched on YouTube once, and the sound a reel uses.
--
-- STRICTLY ADDITIVE and IDEMPOTENT so `python -m db.migrate --apply` accepts it:
--   * CREATE TABLE / ADD COLUMN / CREATE INDEX ... IF NOT EXISTS only
--   * no DROP, no TRUNCATE, no ALTER COLUMN TYPE, no ADD CONSTRAINT, no data changes
-- Existing rows are untouched. A song row is never deleted: un-shortlisting only
-- flips status back to 'new'.

CREATE TABLE IF NOT EXISTS public.trend_music (
    id               BIGSERIAL PRIMARY KEY,
    -- The YouTube video id; the key of every route.
    video_id         TEXT NOT NULL UNIQUE,
    -- 'chart' (YouTube Music chart) | 'sound' (a sound used by scanned reels)
    source           TEXT NOT NULL DEFAULT 'chart',
    title_raw        TEXT NOT NULL DEFAULT '',
    song             TEXT NOT NULL DEFAULT '',
    artist           TEXT NOT NULL DEFAULT '',
    channel          TEXT,
    thumbnail_url    TEXT,
    link             TEXT,
    published_at     TIMESTAMPTZ,
    view_count       BIGINT,
    -- 'lk' and/or 'us' for chart songs
    regions          TEXT[] NOT NULL DEFAULT '{}',
    rank_lk          INTEGER,
    rank_us          INTEGER,
    -- sound source: how many scanned reels use it, on which platforms
    reel_count       INTEGER NOT NULL DEFAULT 0,
    reel_platforms   TEXT[] NOT NULL DEFAULT '{}',
    sound_key        TEXT,
    -- 'new' | 'shortlisted' (validated in application code)
    status           TEXT NOT NULL DEFAULT 'new',
    shortlisted_at   TIMESTAMPTZ,
    first_seen_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS trend_music_status_idx ON public.trend_music (status);
CREATE INDEX IF NOT EXISTS trend_music_source_idx ON public.trend_music (source);
CREATE INDEX IF NOT EXISTS trend_music_last_seen_idx ON public.trend_music (last_seen_at DESC);

-- One row per sound already searched, so a refresh never repeats a 100-unit search.
-- video_id NULL = searched, no match found.
CREATE TABLE IF NOT EXISTS public.trend_sound_matches (
    sound_key    TEXT PRIMARY KEY,
    video_id     TEXT,
    searched_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The sound a scanned reel uses. NULL = unknown (reels saved before this migration).
ALTER TABLE public.trend_items ADD COLUMN IF NOT EXISTS sound_title TEXT;
ALTER TABLE public.trend_items ADD COLUMN IF NOT EXISTS sound_artist TEXT;
ALTER TABLE public.trend_items ADD COLUMN IF NOT EXISTS sound_original BOOLEAN;

-- Same lockdown as migration 050/068: only the service role reaches these tables.
ALTER TABLE public.trend_music ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trend_sound_matches ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.trend_music FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.trend_sound_matches FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.trend_music TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.trend_sound_matches TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.trend_music_id_seq TO service_role;
