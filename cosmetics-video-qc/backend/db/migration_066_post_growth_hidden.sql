-- migration 066: let the team hide a post from the Dashboard "Post Growth" list.
--
-- Additive and non-destructive. Hiding a post only writes a row here; the post, its
-- snapshots and its watchlist entry are never touched, and "restore" deletes only this
-- marker row. Safe to re-run.

BEGIN;

CREATE TABLE IF NOT EXISTS public.post_growth_hidden (
    post_id TEXT PRIMARY KEY REFERENCES public.competitor_posts(id) ON DELETE CASCADE,
    hidden_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.post_growth_hidden ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.post_growth_hidden FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.post_growth_hidden TO service_role;

COMMIT;
