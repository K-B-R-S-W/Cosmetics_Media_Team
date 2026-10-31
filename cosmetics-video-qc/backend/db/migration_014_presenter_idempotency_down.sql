BEGIN;
REVOKE ALL ON FUNCTION public.complete_presenter_registration(TEXT, UUID) FROM service_role;
DROP FUNCTION public.complete_presenter_registration(TEXT, UUID);
REVOKE ALL ON FUNCTION public.record_presenter_match(TEXT, UUID) FROM service_role;
DROP FUNCTION public.record_presenter_match(TEXT, UUID);
DROP TABLE public.presenter_operations;
COMMIT;
