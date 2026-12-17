-- Rollback for migration 073. Never run by the migration runner. Deletes the time history.
BEGIN;
DROP FUNCTION IF EXISTS public.record_user_activity(UUID, TIMESTAMPTZ);
DROP TABLE IF EXISTS public.user_activity_days;
COMMIT;
