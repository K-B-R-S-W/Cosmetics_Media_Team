-- 071_trends_music_clips.sql
-- Latest Music v2: short clips, a usage tag, and sounds taken from scanned reels.
--
-- STRICTLY ADDITIVE and IDEMPOTENT (ADD COLUMN IF NOT EXISTS only; no drops, no data changes).
-- Existing rows are untouched.

-- The id of the sound a scanned reel uses (TikTok musicId / Instagram audioId).
ALTER TABLE public.trend_items ADD COLUMN IF NOT EXISTS sound_id TEXT;

-- The clip the team plays: seconds into the YouTube video. NULL = play from the start.
ALTER TABLE public.trend_music ADD COLUMN IF NOT EXISTS clip_start_sec INTEGER;
ALTER TABLE public.trend_music ADD COLUMN IF NOT EXISTS clip_end_sec INTEGER;

-- How the team plans to use the sound: 'background' | 'start' | 'end' (validated in code).
ALTER TABLE public.trend_music ADD COLUMN IF NOT EXISTS sound_type TEXT;

-- Sounds that come from a reel. The reel with the most views is the evidence; for an
-- original sound (or a song with no YouTube match) the reel is what plays.
ALTER TABLE public.trend_music ADD COLUMN IF NOT EXISTS reel_video_id TEXT;
ALTER TABLE public.trend_music ADD COLUMN IF NOT EXISTS reel_platform TEXT;
ALTER TABLE public.trend_music ADD COLUMN IF NOT EXISTS reel_views BIGINT;
ALTER TABLE public.trend_music ADD COLUMN IF NOT EXISTS sound_original BOOLEAN;
ALTER TABLE public.trend_music ADD COLUMN IF NOT EXISTS sound_link TEXT;

CREATE INDEX IF NOT EXISTS trend_music_reel_views_idx ON public.trend_music (reel_views DESC);
