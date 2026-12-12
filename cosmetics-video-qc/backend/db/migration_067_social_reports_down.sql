-- Rollback for migration 067. Never run by the migration runner.
BEGIN;
DROP TABLE IF EXISTS public.social_reports;
COMMIT;
