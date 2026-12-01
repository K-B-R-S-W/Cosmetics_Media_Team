-- =============================================================================
-- OPTION B — copy product_intel_matches into a slimmer table and swap it in
-- =============================================================================
--
-- ANALYSIS ONLY UNTIL YOU RUN IT. Nothing in this file has been executed.
--
-- ⚠ RUN THIS **AFTER** THE STEP 1 PERSIST GUARD IS DEPLOYED ON THE WORKER.
--   The guard (product_intel/matching_service.py) stops a re-scan rewriting rows
--   whose values did not change. Without it, the next scan rewrites all 57,582
--   rows again and the rejected rows re-inflate immediately: 55,548 rows of
--   evidence JSON come straight back, and the whole rewrite this script pays for
--   is wasted. Deploy the worker image first, confirm one scan converges (see the
--   guard's own convergence test), and only then run this.
--
--   This script is not harmful if run earlier — it compacts faithfully — but the
--   saving will not hold.
--
-- WHAT THIS DOES
--   Builds a new table with the SAME rows and the SAME columns, but with the
--   rejected rows' `evidence` JSON replaced by an empty object, and a
--   `name_score` column carrying the ONE value the rules need from that JSON
--   (`evidence.name.score`). Then it rebuilds the indexes, the constraints, the
--   foreign keys, the grants and RLS, swaps the new table in by RENAME, and
--   finally restores the ORIGINAL object names.
--
--   NO ROW IS DELETED. Every match keeps its id, its key, its state, its
--   confidence, its reason, its decision_detail, its rule and its timestamps.
--   The only change is what a rejected row stores in `evidence`.
--
-- `name_score` — WHY IT STAYS EVEN THOUGH NOTHING READS IT
--   Grep confirms NO application code reads this column: not matching.py,
--   matching_service.py, review.py, the frontend product-detail loader
--   (`loadProductMatches`) or the review loaders. It exists solely as insurance
--   so that the one value `auto_rules._score` extracts from `evidence`
--   (`evidence.name.score`) survives compaction, and a future rule pass over a
--   rejected row can still re-score it. It is deliberately kept rather than
--   dropped for that reason alone.
--
-- WHAT MAY STILL READ `evidence` ON A REJECTED ROW — the safety check
--   Compaction is safe only because no code path reads evidence on a REJECTED
--   row. Verified in:
--     * product_intel/matching.py      — build_candidate reads the CANDIDATE's
--       evidence, never a stored rejected row's; generate_candidates reads offers
--       and own variants only.
--     * product_intel/matching_service.py — _stale_pending_rows reads
--       evidence.name.score from a PENDING row; apply_auto_rules_to_rows reads
--       evidence from rows it was handed, and a rejected row's re-score path uses
--       evidence.name.score / evidence.barcode.
--     * product_intel/review.py        — copies match["evidence"] into the audit
--       snapshot at decision time; never reads a settled rejected row back.
--     * frontend review loaders        — hydrateMatchDetailByIds fetches evidence
--       for the ids on ONE page, and the decided view's rows are hydrated from the
--       database, not from a compacted match.
--     * frontend product detail        — loadProductMatches selects evidence for
--       one product; a rejected row's evidence is not rendered (the expansion
--       reports `candidates_rejected` as a COUNT).
--   Re-verify these five before running if the code has moved on.
--
-- WHY THIS AND NOT VACUUM FULL
--   VACUUM FULL needs a complete new 214 MB copy alongside the old one, and the
--   database has ~101 MB of headroom on the 500 MB limit. That will fail. This
--   script writes only the bytes it keeps (~26 MB of table data), so its peak is
--   about a third of the vacuum's and it fits.
--
-- PEAK EXTRA DISK — THE REAL ARITHMETIC
--   Database now: 399 MB used of a 500 MB limit -> **~101 MB headroom**.
--   The OLD table is ~259 MB total (214 MB table + 45 MB indexes) and it is NOT
--   freed until the manual DROP in step 8. So the true peak is OLD + NEW
--   coexisting:
--
--       old table + old indexes        ~259 MB   (already counted in the 399)
--       new slim table                 ~26 MB
--       new indexes                    ~45 MB
--       step 8 does not run yet        -> new indexes are TEMPORARY duplicates
--       exports for rollback           ~100 MB (outside the database)
--
--   Inside the database the swap adds roughly 71 MB on top of the existing
--   259 MB, taking usage to about 470 MB of 500 MB. That fits, but only just —
--   check the dashboard figure immediately before step 4 and abort if the
--   headroom is under ~85 MB.
--
--   **THE SAVING IS NOT BANKED UNTIL STEP 8 DROPS THE OLD TABLE.** Until then
--   the database is at its largest, not its smallest.
--
-- LOCK BEHAVIOUR
--   The BUILD runs with no lock on the live table; it reads a consistent
--   snapshot under a normal MVCC snapshot. Only the final RENAME (a few
--   milliseconds) takes ACCESS EXCLUSIVE. So the table stays readable for the
--   whole copy, unlike VACUUM FULL.
--
-- RUN ORDER (quiet window, worker stopped, no scan running)
--   0. export both tables (rollback)
--   1. verify the preconditions, the row count, and that no scan is running
--   2. add the name_score column to the LIVE table (additive, instant, nullable)
--   3. backfill name_score on the live table, in batches, so it is not null later
--   4. build the slim table
--   5. rebuild indexes, constraints, FKs on the new table
--   6. DROP the egress view (it binds to the table OID), then swap under one
--      transaction and re-point the audit FK
--   7. rename the new table's constraints and indexes back to the ORIGINAL names
--   8. verify: row counts, states, FKs, object names
--   9. only when satisfied, drop the old table (this is what frees the space)
--  10. recreate public.product_intel_matches_live from
--      product_intel_egress_views.sql  <- REQUIRED after the swap
--
-- ⚠ THE VIEW MUST BE RE-CREATED AFTERWARDS.
--   `public.product_intel_matches_live` is a VIEW, and a view stores the OID of
--   the relation it selects from — not the name. If it exists when the tables are
--   renamed, it goes on reading the OLD data (the table now called
--   `..._matches_old`) and every number it serves becomes stale while looking
--   perfectly healthy. Step 6 therefore DROPs it inside the swap transaction, and
--   step 10 re-creates it from `product_intel_egress_views.sql`.
--
--   The two FUNCTIONS in that file are NOT affected: they are `LANGUAGE sql`,
--   `STABLE`, `SECURITY INVOKER` functions whose bodies are parsed and planned on
--   each call, so they resolve `public.product_intel_matches` BY NAME at execution
--   time (late binding). They need no drop or re-create.
--
-- ROLLBACK
--   Steps 0-5 touch nothing the application reads. The swap in step 6 is inside
--   ONE transaction: if anything fails, ROLLBACK leaves the original table in
--   place. After a successful swap the old table is RENAMED, not dropped, so
--   renaming it back is the rollback. The drop in step 9 is the only
--   irreversible action and it is deliberately a separate, manual step.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. EXPORT FIRST. This is the rollback of last resort.
-- -----------------------------------------------------------------------------
-- From a shell with psql and DATABASE_URL (the direct connection, not pooled):
--
--   pg_dump --data-only --table=public.product_intel_matches \
--           --file=product_intel_matches_$(date +%Y%m%d).sql "$DATABASE_URL"
--   pg_dump --data-only --table=public.product_intel_review_decisions \
--           --file=product_intel_review_decisions_$(date +%Y%m%d).sql "$DATABASE_URL"
--
--   grep -c '^INSERT' product_intel_matches_*.sql     # must be > 0
--
-- Do not continue until both exports exist and are non-empty.

-- -----------------------------------------------------------------------------
-- 1. PRECONDITIONS. Stop if any of these is unexpected.
-- -----------------------------------------------------------------------------
-- 1a. No scan is running. Running this mid-scan loses the scan's writes.
SELECT count(*) AS active_jobs
FROM public.product_intel_scan_jobs
WHERE status IN ('queued', 'running');
-- MUST be 0.

-- 1b. The row counts and sizes we are working from.
SELECT count(*) AS matches_now FROM public.product_intel_matches;
SELECT pg_size_pretty(pg_total_relation_size('public.product_intel_matches')) AS total_now;

-- 1b-ii. The audit table's count, so step 7e has something to compare against.
--     Record this number; it must be identical after the swap.
SELECT count(*) AS decisions_now FROM public.product_intel_review_decisions;

-- 1c. The exact constraint and index names, so the rebuild uses the real ones.
--     Compare this against the rebuild in step 5; if anything here is missing
--     from step 5, STOP and add it, or the swap will silently drop an index.
SELECT conname, contype, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid = 'public.product_intel_matches'::regclass
ORDER BY contype, conname;

SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'product_intel_matches'
ORDER BY indexname;

-- 1d. Row level security and the grants, so they can be restored exactly.
SELECT relrowsecurity, relforcerowsecurity
FROM pg_class WHERE oid = 'public.product_intel_matches'::regclass;

SELECT grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND table_name = 'product_intel_matches'
ORDER BY grantee, privilege_type;

-- -----------------------------------------------------------------------------
-- 2. ADD `name_score` to the LIVE table.
--
--    Additive and instant (a nullable column with no default is a catalog-only
--    change in PostgreSQL 11+). The application is unaffected: nothing reads it
--    yet, and the worker keeps writing rows normally.
-- -----------------------------------------------------------------------------
ALTER TABLE public.product_intel_matches
    ADD COLUMN IF NOT EXISTS name_score DOUBLE PRECISION;

COMMENT ON COLUMN public.product_intel_matches.name_score IS
    'evidence.name.score, lifted out of the JSON so a rule can re-score a row whose evidence is compacted. NULL for rows written before the backfill.';

-- -----------------------------------------------------------------------------
-- 3. BACKFILL name_score on the LIVE table, in bounded batches.
--
--    This MUST complete before the swap, or the slim table has NULLs and the
--    rules lose the one value they need. Run the statement repeatedly until it
--    reports 0 rows. Each iteration touches at most 5,000 rows.
--
--    RUN ONE BATCH FIRST AND CHECK HEADROOM BEFORE LOOPING. An UPDATE writes new
--    tuple versions, so the table grows by roughly the touched rows until vacuum
--    catches up. 57,582 rows of evidence arithmetic is small, but the pre-vacuum
--    growth is real and the database has only ~101 MB of headroom on the 500 MB
--    limit. One batch tells you whether that is comfortable.
-- -----------------------------------------------------------------------------
-- 3a. BEFORE: the size and the dead-tuple count, so the batch cost is measurable.
SELECT
    pg_size_pretty(pg_total_relation_size('public.product_intel_matches')) AS total_before,
    pg_size_pretty(pg_relation_size('public.product_intel_matches'))       AS table_before,
    s.n_live_tup,
    s.n_dead_tup
FROM pg_stat_user_tables s
WHERE s.relname = 'product_intel_matches';

-- 3b. Run this ONE batch, then re-run 3a and compare before continuing.
UPDATE public.product_intel_matches
SET name_score = NULLIF((evidence -> 'name' ->> 'score'), '')::double precision
WHERE id IN (
    SELECT id
    FROM public.product_intel_matches
    WHERE name_score IS NULL
      AND evidence ? 'name'
    LIMIT 5000
);

-- 3c. AFTER the single batch: if n_dead_tup jumped and the table grew by more
--     than a few MB, VACUUM (without FULL) before the next batch to let the
--     space be reused in place. Then repeat 3b until this returns 0.
SELECT
    pg_size_pretty(pg_total_relation_size('public.product_intel_matches')) AS total_after,
    s.n_live_tup,
    s.n_dead_tup
FROM pg_stat_user_tables s
WHERE s.relname = 'product_intel_matches';

-- Re-run 3b until this returns 0.
SELECT count(*) AS still_null
FROM public.product_intel_matches
WHERE name_score IS NULL AND evidence ? 'name';

-- -----------------------------------------------------------------------------
-- 4. BUILD THE SLIM TABLE.
--
--    Same columns, same types, same order. `evidence` keeps its NOT NULL and its
--    default, but a rejected row stores '{}' instead of the JSON.
--
--    EVERY OTHER STATE KEEPS ITS FULL EVIDENCE. Accepted and pending rows are
--    the rows the UI and the rules still decide from, so only `rejected` is
--    compacted. That is where the 48 MB is.
-- -----------------------------------------------------------------------------
CREATE TABLE public.product_intel_matches_new AS
SELECT
    id,
    own_variant_id,
    store_id,
    offer_id,
    confidence,
    state,
    reason,
    decision_detail,
    evidence_hash,
    CASE
        WHEN state = 'rejected' THEN '{}'::jsonb
        ELSE evidence
    END AS evidence,
    first_seen_scan_id,
    last_seen_scan_id,
    reviewed_by,
    reviewed_at,
    review_note,
    created_at,
    updated_at,
    system_rule,
    name_score
FROM public.product_intel_matches;

-- CREATE TABLE AS does not copy a primary key, NOT NULLs, defaults or checks.
-- Re-add them explicitly, matching migration 036 and 044/045 exactly.
ALTER TABLE public.product_intel_matches_new
    ALTER COLUMN id SET NOT NULL,
    ALTER COLUMN id SET DEFAULT gen_random_uuid(),
    ALTER COLUMN own_variant_id SET NOT NULL,
    ALTER COLUMN store_id SET NOT NULL,
    ALTER COLUMN offer_id SET NOT NULL,
    ALTER COLUMN confidence SET NOT NULL,
    ALTER COLUMN state SET NOT NULL,
    ALTER COLUMN state SET DEFAULT 'pending',
    ALTER COLUMN reason SET NOT NULL,
    ALTER COLUMN evidence SET NOT NULL,
    ALTER COLUMN evidence SET DEFAULT '{}'::jsonb,
    ALTER COLUMN evidence_hash SET NOT NULL,
    ALTER COLUMN created_at SET NOT NULL,
    ALTER COLUMN created_at SET DEFAULT now(),
    ALTER COLUMN updated_at SET NOT NULL,
    ALTER COLUMN updated_at SET DEFAULT now();

ALTER TABLE public.product_intel_matches_new
    ADD CONSTRAINT product_intel_matches_new_pkey PRIMARY KEY (id);

ALTER TABLE public.product_intel_matches_new
    ADD CONSTRAINT product_intel_matches_new_key
    UNIQUE (own_variant_id, store_id, offer_id);

ALTER TABLE public.product_intel_matches_new
    ADD CONSTRAINT product_intel_matches_new_confidence_check
    CHECK (confidence IN (
        'barcode_verified', 'confirmed', 'manufacturer_code',
        'name_strong', 'name_medium', 'name_weak', 'barcode_conflict'
    ));

ALTER TABLE public.product_intel_matches_new
    ADD CONSTRAINT product_intel_matches_new_state_check
    CHECK (state IN ('pending', 'accepted', 'rejected', 'sibling'));

ALTER TABLE public.product_intel_matches_new
    ADD CONSTRAINT product_intel_matches_new_reason_check
    CHECK (reason IN (
        'medium_name', 'weak_name', 'barcode_conflict', 'size_ambiguous',
        'edition_unverified', 're_review', 'strong_name', 'barcode',
        'manufacturer_code'
    ));

-- The three FKs from migration 036 (+ the human reviewer column has none).
ALTER TABLE public.product_intel_matches_new
    ADD CONSTRAINT product_intel_matches_new_own_variant_fk
    FOREIGN KEY (own_variant_id)
    REFERENCES public.product_intel_own_variants(id) ON DELETE CASCADE;

ALTER TABLE public.product_intel_matches_new
    ADD CONSTRAINT product_intel_matches_new_store_fk
    FOREIGN KEY (store_id)
    REFERENCES public.product_intel_stores(id);

ALTER TABLE public.product_intel_matches_new
    ADD CONSTRAINT product_intel_matches_new_offer_fk
    FOREIGN KEY (offer_id)
    REFERENCES public.product_intel_offers(id) ON DELETE CASCADE;

ALTER TABLE public.product_intel_matches_new
    ADD CONSTRAINT product_intel_matches_new_first_scan_fk
    FOREIGN KEY (first_seen_scan_id) REFERENCES public.product_intel_scans(id);

ALTER TABLE public.product_intel_matches_new
    ADD CONSTRAINT product_intel_matches_new_last_scan_fk
    FOREIGN KEY (last_seen_scan_id) REFERENCES public.product_intel_scans(id);

-- -----------------------------------------------------------------------------
-- 5. REBUILD EVERY INDEX.
--
--    `pg_indexes` from step 1c must list exactly these; if it lists more, add
--    them here before the swap. An index created after the table was made is
--    not carried over by CREATE TABLE AS.
-- -----------------------------------------------------------------------------
CREATE INDEX product_intel_matches_new_queue_idx
    ON public.product_intel_matches_new (state, confidence, created_at);

CREATE INDEX product_intel_matches_new_own_idx
    ON public.product_intel_matches_new (own_variant_id, state);

CREATE INDEX product_intel_matches_new_store_idx
    ON public.product_intel_matches_new (store_id, state);

CREATE INDEX product_intel_matches_new_detail_idx
    ON public.product_intel_matches_new (decision_detail, store_id)
    WHERE decision_detail IS NOT NULL;

CREATE INDEX product_intel_matches_new_system_rule_idx
    ON public.product_intel_matches_new (system_rule, store_id)
    WHERE system_rule IS NOT NULL;

CREATE INDEX product_intel_matches_new_store_id_idx
    ON public.product_intel_matches_new (store_id, id);

CREATE INDEX product_intel_matches_new_updated_idx
    ON public.product_intel_matches_new (updated_at DESC);

-- The Step 2 list reads filter on state, which every index above covers only as
-- a prefix. This partial index makes the accepted+pending list an index scan.
CREATE INDEX product_intel_matches_new_live_list_idx
    ON public.product_intel_matches_new (state, id)
    WHERE state IN ('accepted', 'pending');

-- -----------------------------------------------------------------------------
-- 6. GRANTS, RLS AND THE SWAP — one transaction.
--
--    The RENAME is the only moment the table is unavailable. Both names move in
--    the same transaction, so no reader can observe a missing table.
--
--    ⚠ THE FOREIGN KEY MUST BE RE-POINTED EXPLICITLY.
--
--    A foreign key is a reference to a table OID, not to a name. After the two
--    renames, `product_intel_review_decisions.match_id` still points at the OID
--    that is now named `product_intel_matches_old` — so a later
--    DROP of the old table would fail, and the 37,862 audit rows would in fact
--    still be validating against the old data. Renaming does NOT move the FK.
--
--    So the FK is dropped and re-created against the new table inside the same
--    transaction. The replacement is identical (match_id -> matches.id, ON
--    DELETE CASCADE), which is what migration 036 declared.
-- -----------------------------------------------------------------------------
-- Find the real constraint name first; it is normally
-- product_intel_review_decisions_match_id_fkey.
SELECT conname
FROM pg_constraint
WHERE conrelid = 'public.product_intel_review_decisions'::regclass
  AND contype = 'f';

BEGIN;

-- 6a. DROP THE EGRESS VIEW FIRST (if it exists).
--
--     A view stores the OID of the relation it reads. If
--     public.product_intel_matches_live exists when the tables are renamed, it
--     keeps reading the OLD rows — the table that becomes `..._matches_old` —
--     and serves stale numbers while looking healthy. It MUST be dropped here and
--     re-created from product_intel_egress_views.sql afterwards (step 10).
--
--     The two FUNCTIONS in that file are late-bound SQL functions and need
--     nothing (see the header).
DROP VIEW IF EXISTS public.product_intel_matches_live;

-- 6b. The swap.
ALTER TABLE public.product_intel_matches      RENAME TO product_intel_matches_old;
ALTER TABLE public.product_intel_matches_new  RENAME TO product_intel_matches;

-- 6c. Re-point the audit table's foreign key at the NEW table. Same definition,
--     same CASCADE, now bound to the table the application reads.
ALTER TABLE public.product_intel_review_decisions
    DROP CONSTRAINT product_intel_review_decisions_match_id_fkey;

ALTER TABLE public.product_intel_review_decisions
    ADD CONSTRAINT product_intel_review_decisions_match_id_fkey
    FOREIGN KEY (match_id)
    REFERENCES public.product_intel_matches(id) ON DELETE CASCADE;

-- 6d. Free the ORIGINAL names, which the OLD table still holds.
--
--     Every one of these names is still on `product_intel_matches_old` at this
--     point: renaming a table does not rename its constraints or indexes. The
--     old table's objects are the ones the migrations created, so THEY are what
--     is in the way, not the new table's `_new_` ones.
--
--     Index names (including the PK/UNIQUE indexes) are unique per SCHEMA, so
--     the old table must give them up before the new table can take them. CHECK
--     and FK names are unique only per table and do not strictly collide, but
--     they are renamed too so the old table is unambiguous while it waits to be
--     dropped in step 9.
--
--     These names are the authoritative ones from migrations 036/038/041/044/045.
--     Idempotent by construction: a second run fails fast on a missing name
--     rather than silently leaving two objects wanting one name.
ALTER TABLE public.product_intel_matches_old
    RENAME CONSTRAINT product_intel_matches_pkey TO product_intel_matches_old_pkey;
ALTER TABLE public.product_intel_matches_old
    RENAME CONSTRAINT product_intel_matches_own_variant_id_store_id_offer_id_key
    TO product_intel_matches_old_unique_key;
ALTER TABLE public.product_intel_matches_old
    RENAME CONSTRAINT product_intel_matches_confidence_check
    TO product_intel_matches_old_confidence_check;
ALTER TABLE public.product_intel_matches_old
    RENAME CONSTRAINT product_intel_matches_state_check
    TO product_intel_matches_old_state_check;
ALTER TABLE public.product_intel_matches_old
    RENAME CONSTRAINT product_intel_matches_reason_check
    TO product_intel_matches_old_reason_check;
ALTER TABLE public.product_intel_matches_old
    RENAME CONSTRAINT product_intel_matches_own_variant_id_fkey
    TO product_intel_matches_old_own_variant_fkey;
ALTER TABLE public.product_intel_matches_old
    RENAME CONSTRAINT product_intel_matches_store_id_fkey
    TO product_intel_matches_old_store_fkey;
ALTER TABLE public.product_intel_matches_old
    RENAME CONSTRAINT product_intel_matches_offer_id_fkey
    TO product_intel_matches_old_offer_fkey;
ALTER TABLE public.product_intel_matches_old
    RENAME CONSTRAINT product_intel_matches_first_seen_scan_id_fkey
    TO product_intel_matches_old_first_scan_fkey;
ALTER TABLE public.product_intel_matches_old
    RENAME CONSTRAINT product_intel_matches_last_seen_scan_id_fkey
    TO product_intel_matches_old_last_scan_fkey;

ALTER INDEX public.product_intel_matches_queue_idx
    RENAME TO product_intel_matches_old_queue_idx;
ALTER INDEX public.product_intel_matches_own_idx
    RENAME TO product_intel_matches_old_own_idx;
ALTER INDEX public.product_intel_matches_store_idx
    RENAME TO product_intel_matches_old_store_idx;
ALTER INDEX public.product_intel_matches_detail_idx
    RENAME TO product_intel_matches_old_detail_idx;
ALTER INDEX public.product_intel_matches_system_rule_idx
    RENAME TO product_intel_matches_old_system_rule_idx;
ALTER INDEX public.product_intel_matches_store_id_idx
    RENAME TO product_intel_matches_old_store_id_idx;
ALTER INDEX public.product_intel_matches_updated_idx
    RENAME TO product_intel_matches_old_updated_idx;

-- 6e. Give the NEW table the ORIGINAL names back.
--
--     These are exactly the names migrations 036/038/041/044/045 created, so the
--     application, its indexes and any external reference see the same schema
--     object names they did before. Verified in step 8b.
--
--     The UNIQUE constraint gets its PostgreSQL default name back
--     (`<table>_<cols>_key`), which is what migration 036's unnamed
--     `UNIQUE (own_variant_id, store_id, offer_id)` produced.
ALTER TABLE public.product_intel_matches
    RENAME CONSTRAINT product_intel_matches_new_pkey TO product_intel_matches_pkey;
ALTER TABLE public.product_intel_matches
    RENAME CONSTRAINT product_intel_matches_new_key
    TO product_intel_matches_own_variant_id_store_id_offer_id_key;
ALTER TABLE public.product_intel_matches
    RENAME CONSTRAINT product_intel_matches_new_confidence_check
    TO product_intel_matches_confidence_check;
ALTER TABLE public.product_intel_matches
    RENAME CONSTRAINT product_intel_matches_new_state_check
    TO product_intel_matches_state_check;
ALTER TABLE public.product_intel_matches
    RENAME CONSTRAINT product_intel_matches_new_reason_check
    TO product_intel_matches_reason_check;
ALTER TABLE public.product_intel_matches
    RENAME CONSTRAINT product_intel_matches_new_own_variant_fk
    TO product_intel_matches_own_variant_id_fkey;
ALTER TABLE public.product_intel_matches
    RENAME CONSTRAINT product_intel_matches_new_store_fk
    TO product_intel_matches_store_id_fkey;
ALTER TABLE public.product_intel_matches
    RENAME CONSTRAINT product_intel_matches_new_offer_fk
    TO product_intel_matches_offer_id_fkey;
ALTER TABLE public.product_intel_matches
    RENAME CONSTRAINT product_intel_matches_new_first_scan_fk
    TO product_intel_matches_first_seen_scan_id_fkey;
ALTER TABLE public.product_intel_matches
    RENAME CONSTRAINT product_intel_matches_new_last_scan_fk
    TO product_intel_matches_last_seen_scan_id_fkey;

ALTER INDEX public.product_intel_matches_new_queue_idx
    RENAME TO product_intel_matches_queue_idx;
ALTER INDEX public.product_intel_matches_new_own_idx
    RENAME TO product_intel_matches_own_idx;
ALTER INDEX public.product_intel_matches_new_store_idx
    RENAME TO product_intel_matches_store_idx;
ALTER INDEX public.product_intel_matches_new_detail_idx
    RENAME TO product_intel_matches_detail_idx;
ALTER INDEX public.product_intel_matches_new_system_rule_idx
    RENAME TO product_intel_matches_system_rule_idx;
ALTER INDEX public.product_intel_matches_new_store_id_idx
    RENAME TO product_intel_matches_store_id_idx;
ALTER INDEX public.product_intel_matches_new_updated_idx
    RENAME TO product_intel_matches_updated_idx;
ALTER INDEX public.product_intel_matches_new_live_list_idx
    RENAME TO product_intel_matches_live_list_idx;

-- Grants, matching migration 036 exactly.
REVOKE ALL ON public.product_intel_matches FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_matches TO service_role;

-- RLS, matching migration 036.
ALTER TABLE public.product_intel_matches ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.product_intel_matches IS
    'Current decision per (own variant, store, offer). Rejected rows store a compact evidence object; see name_score.';

-- This transaction COMMITs the rename, the FK re-point and the name restoration
-- together, so there is no instant where the audit table points at a table the
-- app no longer uses, or where an original index name is missing.
COMMIT;

-- -----------------------------------------------------------------------------
-- 7. VERIFY. Every number must match the before-state.
-- -----------------------------------------------------------------------------
-- 7a. Row count identical. If the swap lost a row, restore from step 0.
SELECT
    (SELECT count(*) FROM public.product_intel_matches)     AS slim_rows,
    (SELECT count(*) FROM public.product_intel_matches_old) AS old_rows;
-- MUST be equal.

-- 7b. The states and confidences must partition identically.
SELECT state, count(*) FROM public.product_intel_matches
GROUP BY state ORDER BY state;
SELECT state, count(*) FROM public.product_intel_matches_old
GROUP BY state ORDER BY state;
-- The two result sets MUST be identical. Compare against the owner's figures:
--   accepted 1,768; pending 266; rejected 55,548.

SELECT confidence, count(*) FROM public.product_intel_matches
GROUP BY confidence ORDER BY confidence;
-- Compare against: barcode_verified 755, confirmed 1,013, name_strong 591,
-- name_weak 10,432, name_medium 5,195, barcode_conflict 39,588.

-- 7c. NO accepted or pending row may have lost its evidence.
SELECT count(*) AS live_rows_without_evidence
FROM public.product_intel_matches
WHERE state IN ('accepted', 'pending')
  AND evidence = '{}'::jsonb;
-- MUST be 0. Those rows still need their evidence.

-- 7d. Every rejected row must have kept its score, or the rules cannot re-score.
SELECT count(*) AS rejected_without_score
FROM public.product_intel_matches
WHERE state = 'rejected' AND name_score IS NULL;
-- Should be 0 for rows that had a score. Some pre-045 rows may legitimately be
-- NULL; note the number rather than being surprised by it.

-- 7e. The review_decisions FK must now point at the NEW table.
--
--     This is the check that proves step 6's re-point worked. Before the swap
--     this referenced the same table by name; after it, it must reference
--     public.product_intel_matches and NOT public.product_intel_matches_old.
SELECT conname, confrelid::regclass AS references
FROM pg_constraint
WHERE conrelid = 'public.product_intel_review_decisions'::regclass
  AND contype = 'f';
-- MUST reference public.product_intel_matches. If it says _old, the DROP/
-- ADD CONSTRAINT pair did not run and the audit table is still bound to the
-- obsolete data — re-run step 6's two ALTERs.

SELECT count(*) AS decisions_rows FROM public.product_intel_review_decisions;
-- MUST equal the count recorded before the swap.

-- 7f. The sizes.
SELECT pg_size_pretty(pg_total_relation_size('public.product_intel_matches')) AS slim_total,
       pg_size_pretty(pg_total_relation_size('public.product_intel_matches_old')) AS old_total;

ANALYZE public.product_intel_matches;

-- -----------------------------------------------------------------------------
-- 8b. OBJECT NAMES — every ORIGINAL name must be back on the live table.
--
--     This is the check for step 6d/6e. It FAILS LOUDLY (raises, rather than
--     returning a row you have to read) if any original name is missing, so a
--     half-finished rename cannot be mistaken for success.
--
--     The list is the names migrations 036/038/041/044/045 created, plus the
--     live-list index this script adds.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    expected text[] := ARRAY[
        -- constraints
        'product_intel_matches_pkey',
        'product_intel_matches_own_variant_id_store_id_offer_id_key',
        'product_intel_matches_confidence_check',
        'product_intel_matches_state_check',
        'product_intel_matches_reason_check',
        'product_intel_matches_own_variant_id_fkey',
        'product_intel_matches_store_id_fkey',
        'product_intel_matches_offer_id_fkey',
        'product_intel_matches_first_seen_scan_id_fkey',
        'product_intel_matches_last_seen_scan_id_fkey',
        -- indexes
        'product_intel_matches_queue_idx',
        'product_intel_matches_own_idx',
        'product_intel_matches_store_idx',
        'product_intel_matches_detail_idx',
        'product_intel_matches_system_rule_idx',
        'product_intel_matches_store_id_idx',
        'product_intel_matches_updated_idx',
        'product_intel_matches_live_list_idx'
    ];
    missing text[];
BEGIN
    SELECT array_agg(name) INTO missing
    FROM unnest(expected) AS name
    WHERE NOT EXISTS (
        SELECT 1 FROM pg_class c
        WHERE c.relname = name
          AND c.relnamespace = 'public'::regnamespace
    )
      AND NOT EXISTS (
        SELECT 1 FROM pg_constraint k
        WHERE k.conname = name
          AND k.conrelid = 'public.product_intel_matches'::regclass
    );

    IF missing IS NOT NULL THEN
        RAISE EXCEPTION
            'object names not restored on product_intel_matches: %', missing;
    END IF;

    RAISE NOTICE 'OK: all % original object names are back', array_length(expected, 1);
END
$$;

-- 8c. And the same list, printed so the result can be pasted into a change record.
SELECT 'constraint' AS kind, conname AS name
FROM pg_constraint
WHERE conrelid = 'public.product_intel_matches'::regclass
UNION ALL
SELECT 'index', indexname
FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'product_intel_matches'
ORDER BY kind, name;

-- -----------------------------------------------------------------------------
-- 9. CLEANUP — ONLY after step 7 and 8b pass and the app has been exercised.
--
--    The old table is the rollback. Keep it until a real page load and a real
--    review decision have both worked. It costs its 259 MB until dropped, so
--    **the disk saving is not banked until this runs** — until then the database
--    sits at its largest (old + new coexisting).
--
--    If you need to roll back instead, run:
--      BEGIN;
--      ALTER TABLE product_intel_matches      RENAME TO product_intel_matches_slim;
--      ALTER TABLE product_intel_matches_old  RENAME TO product_intel_matches;
--      COMMIT;
--    (and re-create the view from product_intel_egress_views.sql, because the
--     rollback renames the tables again)
-- -----------------------------------------------------------------------------
-- DROP TABLE public.product_intel_matches_old;

-- -----------------------------------------------------------------------------
-- 10. REQUIRED AFTER THE SWAP — re-create the read-only view.
--
--     Step 6a dropped it because a view binds to a table OID, not a name. Run
--     the whole of product_intel_egress_views.sql now. The two FUNCTIONS in that
--     file are late-bound and need no action, but running the file again is
--     harmless (every object is CREATE OR REPLACE).
--
--     Verify afterwards:
--         SELECT count(*) FROM public.product_intel_matches_live;
--     It must return the accepted+pending count (2,034 today: 1,768 + 266),
--     NOT the full table count (57,582). If it returns 57,582 the view is reading
--     the wrong relation and must be dropped and re-created.
-- -----------------------------------------------------------------------------
