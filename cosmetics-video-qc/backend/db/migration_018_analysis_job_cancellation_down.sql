BEGIN;

REVOKE ALL ON FUNCTION public.cancel_analysis_job(UUID) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.cancel_analysis_job(UUID);

COMMIT;
