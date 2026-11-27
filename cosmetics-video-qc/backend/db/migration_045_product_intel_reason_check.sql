-- 045_product_intel_decision_detail.sql
-- Product Intel (CHECKPOINT 11 section A): the final matching model names more
-- specific reasons than the 036 CHECK on `reason` allows.
--
-- ADDITIVE ONLY. Nothing existing is altered:
--   * `reason` keeps its 036 CHECK and still receives a compatible legacy
--     class ('strong_name', 'weak_name', 'barcode', 'barcode_conflict'), so a
--     rollback of the application code needs no database change and every old
--     reader keeps working;
--   * `decision_detail` is the precise cause the new UI and the queue filter
--     use. It is nullable, has no CHECK, and is NULL on every pre-existing row,
--     which therefore keeps displaying its own stored reason.
--
-- Values the model may write to decision_detail:
--   confirmed_by_rule, ambiguous_name, size_unknown,
--   below_threshold, size_conflict, form_conflict,
--   number_conflict, variant_conflict, bundle_conflict
--
-- No row is read, rewritten or deleted. Safe to re-run.

ALTER TABLE public.product_intel_matches
    ADD COLUMN IF NOT EXISTS decision_detail TEXT;

CREATE INDEX IF NOT EXISTS product_intel_matches_detail_idx
    ON public.product_intel_matches (decision_detail, store_id)
    WHERE decision_detail IS NOT NULL;
