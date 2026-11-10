-- ==============================================================================
-- Migration 022: Social KPI view — typed targets and CSV-imported metrics.
--
-- The monthly social KPIs mix two sources:
--   * PUBLIC numbers, scraped into `competitor_profile_snapshots` (followers, likes) and
--     `competitor_posts` (views, engagement) for the competitors AND our own flagged
--     pages (competitors.is_own, added in 021). No account access is involved.
--   * PRIVATE numbers that no scraper can see (reach, ad spend, link clicks, ...), which
--     the media team imports from a CSV export. They are stored here, keep the entered
--     currency, and are labelled "Imported (CSV)" in the app.
--
-- Additive and idempotent. Apply with:
--     supabase db execute --file backend/db/migration_022_social_kpi.sql
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------- typed targets ---

-- Forecast targets typed in by the user, per account/platform/metric/month.
CREATE TABLE IF NOT EXISTS public.kpi_targets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account TEXT NOT NULL,
    platform TEXT NOT NULL CHECK (platform IN ('facebook', 'instagram', 'tiktok', 'youtube')),
    metric TEXT NOT NULL,
    month DATE NOT NULL,
    target NUMERIC,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (account, platform, metric, month)
);

-- ------------------------------------------------------------------ imports ---

CREATE TABLE IF NOT EXISTS public.kpi_imports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    platform TEXT NOT NULL,
    account TEXT NOT NULL,
    file_name TEXT,
    row_count INT NOT NULL DEFAULT 0,
    imported_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One value per (platform, account, metric, period). A re-import replaces a value only
-- after the user confirms the diff in the uploader.
CREATE TABLE IF NOT EXISTS public.kpi_manual_metrics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    import_id UUID REFERENCES public.kpi_imports(id) ON DELETE SET NULL,
    platform TEXT NOT NULL CHECK (platform IN ('facebook', 'instagram', 'tiktok', 'youtube')),
    account TEXT NOT NULL,
    metric TEXT NOT NULL CHECK (metric IN (
        'views', 'reach', 'viewers', 'content_interactions', 'link_clicks',
        'profile_visits', 'follows', 'ad_spend', 'messaging_conversations', 'ad_reach'
    )),
    period_start DATE NOT NULL,
    period_end DATE NOT NULL,
    -- Money keeps the entered value; currency is never converted here.
    value NUMERIC NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (platform, account, metric, period_start)
);

CREATE INDEX IF NOT EXISTS idx_kpi_manual_metrics_lookup
    ON public.kpi_manual_metrics(platform, account, metric, period_start);
CREATE INDEX IF NOT EXISTS idx_kpi_manual_metrics_period
    ON public.kpi_manual_metrics(period_start DESC);

-- ----------------------------------------------------------------- access -----

ALTER TABLE public.kpi_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kpi_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kpi_manual_metrics ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.kpi_targets FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.kpi_imports FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.kpi_manual_metrics FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.kpi_targets TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.kpi_imports TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.kpi_manual_metrics TO service_role;

COMMIT;
