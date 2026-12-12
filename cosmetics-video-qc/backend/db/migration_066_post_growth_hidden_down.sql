-- Rollback for migration 066. Never run by the migration runner.
BEGIN;
DROP TABLE IF EXISTS public.post_growth_hidden;
COMMIT;
