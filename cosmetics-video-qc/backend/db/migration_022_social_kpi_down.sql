-- ==============================================================================
-- Migration 022 DOWN: remove the Social KPI tables.
--
-- Drops only what 022 created. The typed targets and every CSV-imported metric go with
-- their tables; the scraped public numbers live elsewhere and are untouched.
-- ==============================================================================

BEGIN;

DROP INDEX IF EXISTS public.idx_kpi_manual_metrics_lookup;
DROP INDEX IF EXISTS public.idx_kpi_manual_metrics_period;
DROP TABLE IF EXISTS public.kpi_manual_metrics;
DROP TABLE IF EXISTS public.kpi_imports;
DROP TABLE IF EXISTS public.kpi_targets;

COMMIT;
