-- 049_product_intel_snapshot_kind.sql
-- Product Intel: allow the Dashboard section's snapshot kind.
--
-- WHY
--   CHECKPOINT 12 G added `dashboard_section` as a snapshot kind so the
--   Dashboard's Product Intel section could be served from one small read. The
--   kind CHECK in migration 040 lists only ('overview','brand_presence'), so the
--   very first upsert failed with
--
--     new row for relation "product_intel_snapshots" violates check constraint
--     "product_intel_snapshots_kind_check"
--
--   and the route's catch turned that into `available: false`, which the
--   Dashboard rendered as "Product Intel is unavailable right now".
--
--   CHECKPOINT 13 D15.1 already makes the response independent of the cache, so
--   this migration is a PERFORMANCE change, not a correctness one: it restores the
--   intended snapshot read-through for that one kind.
--
-- STRICTLY ADDITIVE, Product Intel only, idempotent. No column, index, policy or
-- row changes. No other kind is added or removed and no existing row is touched:
-- widening a CHECK can only accept more rows, never reject one that was valid.
--
-- NOT APPLIED as of CHECKPOINT 13. The owner decides.

-- Drop the 040 CHECK by name, exactly as 040 created it, then re-add it with the
-- third kind. `IF EXISTS` keeps a re-run safe.
ALTER TABLE public.product_intel_snapshots
    DROP CONSTRAINT IF EXISTS product_intel_snapshots_kind_check;

ALTER TABLE public.product_intel_snapshots
    ADD CONSTRAINT product_intel_snapshots_kind_check
    CHECK (kind IN ('overview', 'brand_presence', 'dashboard_section'));

-- The unique (kind, trust_mode) constraint from 040 already covers the new kind,
-- so the existing product_intel_snapshots_version_idx serves it unchanged.
