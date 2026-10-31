BEGIN;
UPDATE storage.buckets SET public = false WHERE id IN ('videos', 'frames', 'reports', 'exports');
COMMIT;
