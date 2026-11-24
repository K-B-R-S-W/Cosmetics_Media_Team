-- ==============================================================================
-- Migration 031 DOWN (RUN 15 / F2-01): restore the two-value prediction_status CHECK.
--
-- WHAT IT DOES WITH EXISTING 'UNAVAILABLE' ROWS: it rewrites them to
-- 'LOCKED_MUST_FIX' first. Reverting the CHECK while rows still hold a value the
-- CHECK forbids would fail, and the only alternatives are worse:
--   * deleting the reports throws the analysis away — the exact harm F2-01 fixed;
--   * 'UNLOCKED' would claim a forecast exists when the stage actually raised, which
--     is the false claim F-08 was written to remove.
-- 'LOCKED_MUST_FIX' is the honest nearest state: it says "there is no forecast for
-- this report", which is exactly what UNAVAILABLE meant. The
-- `full_report_json.artifacts.prediction_status` value is left untouched, so the
-- Analyzer still shows "Prediction unavailable" for these rows.
--
-- The rewrite is scoped to the affected rows only and is idempotent (a second run
-- matches nothing). Take a backup first if you need to keep the original value.
-- ==============================================================================

BEGIN;

UPDATE public.reports
   SET prediction_status = 'LOCKED_MUST_FIX'
 WHERE prediction_status = 'UNAVAILABLE';

ALTER TABLE public.reports
    DROP CONSTRAINT IF EXISTS reports_prediction_status_check;

ALTER TABLE public.reports
    ADD CONSTRAINT reports_prediction_status_check
    CHECK (prediction_status IN ('UNLOCKED', 'LOCKED_MUST_FIX'));

COMMIT;
