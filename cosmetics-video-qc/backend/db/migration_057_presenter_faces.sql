-- 057_presenter_faces.sql
-- Phase C: OpenCV YuNet + SFace presenter tracking ("Same presenter detected").
-- Additive and idempotent; RLS locked down to service_role only.

CREATE EXTENSION IF NOT EXISTS vector;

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
