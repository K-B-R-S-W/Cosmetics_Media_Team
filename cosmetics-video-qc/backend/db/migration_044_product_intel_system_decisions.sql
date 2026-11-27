-- 044_product_intel_system_decisions.sql
-- Product Intel (CHECKPOINT 9): automatic review rules.
--
-- Additive only. Nothing here alters an existing column or constraint:
--   * `reviewed_by` on product_intel_matches stays UUID (human decisions), so a
--     system decision is identified by the audit row's `reviewer_id_text`, never
--     by writing a non-UUID string into a UUID column.
--   * product_intel_review_decisions gets three nullable columns that name the
--     automatic decision and let an undone row stay out of the rules forever.
--
-- Safe to re-run.

ALTER TABLE public.product_intel_review_decisions
    ADD COLUMN IF NOT EXISTS reviewer_kind TEXT
        CHECK (reviewer_kind IN ('human', 'system'));

ALTER TABLE public.product_intel_review_decisions
    ADD COLUMN IF NOT EXISTS system_rule TEXT;

ALTER TABLE public.product_intel_review_decisions
    ADD COLUMN IF NOT EXISTS undone_at TIMESTAMPTZ;

-- `reviewed_by` is UUID (a person's user id), so it cannot hold the spec's
-- 'system:rule:<name>' string and changing its type is destructive. The rule
-- that decided a match is therefore named on the match row itself; a system
-- decision leaves reviewed_by NULL so a human and a rule are never confused.
ALTER TABLE public.product_intel_matches
    ADD COLUMN IF NOT EXISTS system_rule TEXT;

CREATE INDEX IF NOT EXISTS product_intel_matches_system_rule_idx
    ON public.product_intel_matches (system_rule, store_id)
    WHERE system_rule IS NOT NULL;

CREATE INDEX IF NOT EXISTS product_intel_review_decisions_system_idx
    ON public.product_intel_review_decisions (system_rule, created_at DESC)
    WHERE system_rule IS NOT NULL;

-- Pair keys whose system decision a person undid. The rules read this before
-- writing, so an undone decision is never re-decided automatically.
CREATE INDEX IF NOT EXISTS product_intel_review_decisions_undo_idx
    ON public.product_intel_review_decisions (match_id, created_at DESC)
    WHERE undone_at IS NOT NULL;
