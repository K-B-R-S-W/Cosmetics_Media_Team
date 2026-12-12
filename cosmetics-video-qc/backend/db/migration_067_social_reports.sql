-- migration 067: monthly Social Report (one PDF per month, own accounts only).
--
-- Additive and idempotent. A row is one requested report; the worker claims queued
-- rows, builds the PDF from real database rows and stores its key here.

BEGIN;

CREATE TABLE IF NOT EXISTS public.social_reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    month TEXT NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'completed', 'failed')),
    requested_by TEXT NOT NULL DEFAULT 'ui',
    pdf_key TEXT,
    model TEXT,
    narrative_status TEXT,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_social_reports_month
    ON public.social_reports(month, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_social_reports_status
    ON public.social_reports(status, created_at);

ALTER TABLE public.social_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.social_reports FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.social_reports TO service_role;

COMMIT;
