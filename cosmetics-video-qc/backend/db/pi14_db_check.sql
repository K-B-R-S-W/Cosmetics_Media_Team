-- CHECKPOINT 14 D14.7a — READ-ONLY database check.
--
-- Every statement here is a SELECT or a catalog read. Nothing is written, dropped or
-- altered. Run it, save the output, and paste the whole thing into the report.
--
--   python -m db.pi14_db_check  (or psql -f db/pi14_db_check.sql)
--
-- It answers three questions:
--   1. which migration files exist, and which the ledger records as applied;
--   2. for every Product Intel migration (030 onward), whether the objects it
--      creates are really present;
--   3. the CURRENT snapshot kind CHECK, so the 049 decision can be made on facts.

\echo '=== 1. applied_migrations ledger (name, applied_at, applied_by) ==='
SELECT name, applied_at, applied_by, notes
  FROM public.applied_migrations
 ORDER BY name;

\echo '=== 2. Product Intel tables and their column counts ==='
SELECT c.relname AS table_name,
       count(a.attname) AS column_count
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
 WHERE n.nspname = 'public'
   AND c.relkind = 'r'
   AND c.relname LIKE 'product_intel%'
 GROUP BY c.relname
 ORDER BY c.relname;

\echo '=== 3. the snapshot kind CHECK (pg_get_constraintdef) ==='
SELECT conname, pg_get_constraintdef(oid) AS definition
  FROM pg_constraint
 WHERE conrelid = 'public.product_intel_snapshots'::regclass
 ORDER BY conname;

\echo '=== 4. does image_url exist on product_intel_offers? ==='
SELECT column_name, data_type, is_nullable
  FROM information_schema.columns
 WHERE table_schema = 'public'
   AND table_name = 'product_intel_offers'
   AND column_name IN ('image_url', 'gtin', 'barcode', 'size_text')
 ORDER BY column_name;

\echo '=== 5. any row already using kind = dashboard_section? ==='
SELECT kind, trust_mode, count(*) AS rows
  FROM public.product_intel_snapshots
 GROUP BY kind, trust_mode
 ORDER BY kind, trust_mode;

\echo '=== 6. row counts for the Product Intel tables ==='
SELECT 'products' AS entity, count(*) FROM public.product_intel_own_products
UNION ALL SELECT 'variants', count(*) FROM public.product_intel_own_variants
UNION ALL SELECT 'offers', count(*) FROM public.product_intel_offers
UNION ALL SELECT 'matches', count(*) FROM public.product_intel_matches
UNION ALL SELECT 'stores', count(*) FROM public.product_intel_stores
UNION ALL SELECT 'store_scans', count(*) FROM public.product_intel_store_scans
UNION ALL SELECT 'events', count(*) FROM public.product_intel_events;

\echo '=== 7. RLS enabled and policies on the Product Intel tables ==='
SELECT c.relname AS table_name,
       c.relrowsecurity AS rls_enabled,
       count(p.polname) AS policy_count
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_policy p ON p.polrelid = c.oid
 WHERE n.nspname = 'public'
   AND c.relname LIKE 'product_intel%'
   AND c.relkind = 'r'
 GROUP BY c.relname, c.relrowsecurity
 ORDER BY c.relname;

\echo '=== 8. indexes on the Product Intel tables ==='
SELECT tablename, indexname
  FROM pg_indexes
 WHERE schemaname = 'public'
   AND tablename LIKE 'product_intel%'
 ORDER BY tablename, indexname;
