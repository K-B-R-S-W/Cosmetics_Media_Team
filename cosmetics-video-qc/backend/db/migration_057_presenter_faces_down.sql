-- 057_presenter_faces_down.sql
-- Revert 057: drop presenter_appearances and presenter_people.
-- Never run this through `python -m db.migrate`; written rollback for the owner.

BEGIN;

DROP TABLE IF EXISTS public.presenter_appearances;
DROP TABLE IF EXISTS public.presenter_people;

COMMIT;
