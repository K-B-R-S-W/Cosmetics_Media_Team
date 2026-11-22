-- 026_history_cursor_index_down.sql
-- Reverses migration_026_history_cursor_index.sql.
-- The index is a read-path optimisation only; dropping it loses no data.

DROP INDEX IF EXISTS public.reports_created_at_id_idx;
