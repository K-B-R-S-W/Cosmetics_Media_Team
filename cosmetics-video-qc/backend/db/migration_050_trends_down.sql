-- 050_trends_down.sql
-- Revert 050: drop ONLY the three Trend tables this migration created.
--
-- NEVER run this through `python -m db.migrate` (the repo's single write path
-- forbids *_down.sql execution). It exists so the owner has a written rollback.
--
-- It drops whole tables, which also removes every trend_seeds / trend_runs /
-- trend_items row. That is data loss and therefore needs the owner's explicit
-- approval before it is ever run. No other table is named here.

BEGIN;

DROP TABLE IF EXISTS public.trend_items;
DROP TABLE IF EXISTS public.trend_runs;
DROP TABLE IF EXISTS public.trend_seeds;

COMMIT;
