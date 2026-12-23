-- migration 075: link a fixed video (V2, V3...) to the original upload.
--
-- Additive and non-destructive: two nullable columns and one index. No existing row is
-- changed. NULL means an ordinary upload, so everything saved before this migration
-- stays exactly as it is. The version number is not stored: it is the position among
-- the saved reports of the same original.
-- Safe to re-run.

BEGIN;

-- The original upload (V1) this video is a fixed version of.
ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS root_video_id UUID;
-- The analysis job of the version this one is compared with.
ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS previous_job_id UUID;

CREATE INDEX IF NOT EXISTS idx_videos_root_video_id
    ON public.videos (root_video_id) WHERE root_video_id IS NOT NULL;

COMMIT;
