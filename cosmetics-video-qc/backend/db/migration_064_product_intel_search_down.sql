-- Reverses 064. DELETES every search and suggestion: get approval first.
-- Offers and matches a person already decided are kept.

DROP FUNCTION IF EXISTS public.claim_next_product_intel_search(TEXT);
DROP TABLE IF EXISTS public.product_intel_suggestions;
DROP TABLE IF EXISTS public.product_intel_searches;
