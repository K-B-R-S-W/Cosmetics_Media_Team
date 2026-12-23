-- Reverse of migration 075. Loses the links between versions; the reports stay.
BEGIN;
DROP INDEX IF EXISTS public.idx_videos_root_video_id;
ALTER TABLE public.videos DROP COLUMN IF EXISTS previous_job_id;
ALTER TABLE public.videos DROP COLUMN IF EXISTS root_video_id;
COMMIT;
