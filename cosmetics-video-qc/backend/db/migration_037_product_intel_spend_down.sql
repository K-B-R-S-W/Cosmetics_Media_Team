-- 037 DOWN: remove the Product Intel paid-fallback ledger.
-- Manual rollback only.
DROP TABLE IF EXISTS public.product_intel_spend_ledger;
