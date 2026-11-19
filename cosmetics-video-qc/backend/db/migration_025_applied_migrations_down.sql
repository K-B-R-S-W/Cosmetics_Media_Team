-- 025_applied_migrations_down.sql
-- Destructive rollback: drops the migration ledger. Use manually and only after
-- confirming no automation depends on it.
DROP TABLE IF EXISTS public.applied_migrations;
