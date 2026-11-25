-- 036 DOWN: remove matches, review decisions, aliases, rules and brand listings.
-- Manual rollback only, after 037 has been rolled back.
DROP TABLE IF EXISTS public.product_intel_brand_listings;
DROP TABLE IF EXISTS public.product_intel_exclusion_rules;
DROP TABLE IF EXISTS public.product_intel_brand_aliases;
DROP TABLE IF EXISTS public.product_intel_review_decisions;
DROP TABLE IF EXISTS public.product_intel_matches;
