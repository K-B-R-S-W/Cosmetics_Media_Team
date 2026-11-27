-- 045_product_intel_decision_detail_down.sql
-- Reverses only the additive column this migration introduced.
--
-- Safe at any time: the legacy `reason` column is untouched by 045, so dropping
-- `decision_detail` loses no decision. Rows written after 045 then fall back to
-- their legacy `reason` class in the UI.

DROP INDEX IF EXISTS public.product_intel_matches_detail_idx;

ALTER TABLE public.product_intel_matches
    DROP COLUMN IF EXISTS decision_detail;
