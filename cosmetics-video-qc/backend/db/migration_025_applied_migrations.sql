-- 025_applied_migrations.sql
-- Ledger for manually applied SQL migrations. Apply before the pending
-- migrations; it is additive and idempotent. RLS is enabled with no policies,
-- matching the public-schema lockdown: only service_role can read/write it.
BEGIN;

CREATE TABLE IF NOT EXISTS public.applied_migrations (
    name TEXT PRIMARY KEY,
    checksum TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    applied_by TEXT,
    notes TEXT
);

ALTER TABLE public.applied_migrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.applied_migrations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.applied_migrations TO service_role;

COMMIT;
