-- 026_history_cursor_index.sql
-- RUN 2 / W4: keyset pagination for the Analyzer History list.
--
-- The list orders by (created_at DESC, id DESC) and pages with a tuple cursor.
-- created_at is not unique, so the id tiebreaker is part of the key, not a
-- decoration: without it two reports sharing a timestamp can be skipped or
-- returned twice across a page boundary.
--
-- Plain CREATE INDEX (not CONCURRENTLY) so it runs inside the SQL editor's
-- transaction; reports is small (tens of rows today) so the write lock is brief.
-- Safe to re-run.

CREATE INDEX IF NOT EXISTS reports_created_at_id_idx
  ON public.reports (created_at DESC, id DESC);
