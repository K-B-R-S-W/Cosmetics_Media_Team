-- 044_product_intel_system_decisions_down.sql
-- Reverses only what 044 added. Existing rows and columns are untouched.

DROP INDEX IF EXISTS public.product_intel_review_decisions_undo_idx;
DROP INDEX IF EXISTS public.product_intel_review_decisions_system_idx;
DROP INDEX IF EXISTS public.product_intel_matches_system_rule_idx;

ALTER TABLE public.product_intel_matches
    DROP COLUMN IF EXISTS system_rule;

ALTER TABLE public.product_intel_review_decisions
    DROP COLUMN IF EXISTS undone_at;

ALTER TABLE public.product_intel_review_decisions
    DROP COLUMN IF EXISTS system_rule;

ALTER TABLE public.product_intel_review_decisions
    DROP COLUMN IF EXISTS reviewer_kind;
