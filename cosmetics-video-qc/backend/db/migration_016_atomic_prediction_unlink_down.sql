BEGIN;
REVOKE ALL ON FUNCTION public.unlink_prediction_post(UUID, BOOLEAN) FROM service_role;
DROP FUNCTION public.unlink_prediction_post(UUID, BOOLEAN);
COMMIT;
