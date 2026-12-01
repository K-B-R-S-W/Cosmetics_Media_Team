# Product Intel — Step 5: database size analysis

ANALYSIS ONLY. Nothing in this document has been run. No row is deleted, no
schema is changed, and no matcher behaviour is altered by the code in this
commit. The two scripts in `backend/db/` are for the owner to run by hand.

Owner's measurements, 1 December 2026:

| table | size | rows |
| --- | --- | --- |
| `product_intel_matches` | 214 MB table + 45 MB indexes (259 MB) | 57,582 |
| `product_intel_review_decisions` | 47 MB | 37,862 |
| `product_intel_offers` | 19 MB | 16,585 |
| `product_intel_events` | 2.4 MB | 4,223 |

`pgstattuple_approx` on `product_intel_matches`: **74 MB live, ~149 MB (67%)
free inside the file**, dead rows only 116–1,457. Database total 399 MB of a
500 MB Free-plan limit.

The shape of that 149 MB is the finding: a table whose *live* data is 74 MB
sitting in a 214 MB file, with almost no dead tuples, means the space was
**rewritten**, not deleted. `VACUUM` will not reclaim it; only `VACUUM FULL` or a
table rewrite will.

---

## a) Every writer of `product_intel_matches` and `product_intel_review_decisions`

### `product_intel_matches`

| writer | path | writes |
| --- | --- | --- |
| `matching_service.persist_candidates` | worker, every store scan | the bulk upsert of every candidate |
| `auto_rules` (via `apply_auto_rules_to_rows`) | worker, inside the persist above | state/confidence/reason/rule on decided rows |
| `repository.update_matches_batch` | `scripts/product_intel_apply_rules.py` | bulk rule re-application |
| `repository.set_match_decision` | `review.py::persist_decision` | one row, a reviewer's decision |
| `POST /api/product-intel/review/[id]` | Supabase update + audit insert | one row |
| `POST /api/product-intel/review/[id]/undo` | Supabase update + audit insert + undo stamp | one row |
| `repository.list_*` | reads only | n/a |

### `product_intel_review_decisions`

| writer | path |
| --- | --- |
| `matching_service.persist_candidates` → `repository.record_review_decisions_bulk` | one audit row per row a RULE decided, per scan |
| `review.py::persist_decision` → `repository.record_review_decision` | one audit row per human decision |
| `POST /api/product-intel/review/[id]` | inserts the human audit row |
| `POST /api/product-intel/review/[id]/undo` | inserts an `undo` row and stamps `undone_at` on the system rows |

No `UPDATE` ever rewrites every audit row, and no delete exists anywhere. That is
consistent with its 47 MB being genuine live data (37,862 rows ≈ 1.3 KB each,
carrying `evidence_snapshot`), not free space.

### Do upserts rewrite unchanged rows on every scan? **Yes — and this is the cause.**

`matching_service.persist_candidates` contains a changed-only guard, but its
second condition can never hold for a pre-existing row on a new scan:

```python
if (
    existing
    and existing.get("evidence_hash") == candidate.get("evidence_hash")
    and str(existing.get("last_seen_scan_id") or "") == str(scan_id)   # <-- CURRENT scan id
):
    continue
```

`last_seen_scan_id` holds the id of the scan that last wrote the row, i.e. the
PREVIOUS scan. It is compared against the CURRENT `scan_id`, so on every new scan
the two differ for every row and nothing is skipped. Every candidate falls
through to

```python
merged["updated_at"] = now_iso()
...
repo.upsert_matches_bulk(merged_rows, ...)
```

The upsert's conflict target is `(own_variant_id, store_id, offer_id)`, so each
statement is an `ON CONFLICT DO UPDATE` that writes a **new tuple version for all
57,582 rows**. In PostgreSQL an `UPDATE` leaves the old tuple dead and the new one
live; 18 full scans is roughly 18 × 74 MB of rewritten tuples against a 74 MB
live set, which is how a 74 MB table occupies a 214 MB file with almost no dead
tuples left (autovacuum had reclaimed the dead ones but cannot return the space
to the filesystem).

It is also why `data_version` moves after every scan: `computeDataVersion` hashes
`MAX(updated_at)`, and `updated_at` was rewritten for every row.

**The proposed guard (NOT applied — this step is analysis only):**

```python
# Replace the scan-id comparison with a comparison of the DATA.
if existing and existing.get("evidence_hash") == candidate.get("evidence_hash"):
    # The pair's evidence is unchanged. Its state may still have moved (a rule
    # or a reviewer decided it), so only skip when nothing the row stores differs.
    merged = reconcile_candidate(existing, candidate)   # already state-preserving
    if not _row_materially_changed(existing, merged):
        # Stamp only last_seen_scan_id, so the next scan's "touched" set is
        # still correct, and leave updated_at alone.
        ...
        continue
```

`_row_materially_changed` compares the columns the writer can actually change
(`state`, `confidence`, `reason`, `decision_detail`, `system_rule`,
`review_note`, `reviewed_by`, `reviewed_at`, `evidence_hash`). If none differ, the
row is left alone. This is the single highest-value change in the whole task:

- it stops ~57,582 tuple rewrites per scan (the 149 MB of free space stops
  growing back);
- it stops `MAX(updated_at)` moving, so `data_version` only changes when data
  really changed — which is what makes the Step 1 cache actually hit;
- it is behaviour-preserving: a row whose evidence and decision are unchanged is
  the same row.

The guard must keep writing `last_seen_scan_id`, because `_stale_pending_rows`
uses the touched-key set to retire rows whose pair disappeared. That is the one
column whose update cannot be skipped, and it is a single small column.

---

## b) How candidate pairs are generated, and what the rejected rows are for

`matching.generate_candidates(own_variants, offers)`:

1. Index the offers by GTIN, by manufacturer code, and by brand; unbranded offers
   go in one list.
2. For each of OUR variants, gather the offers that share its GTIN, its
   manufacturer code, or its brand (unbranded only when we are unbranded).
3. `build_candidate` for each pair. It hard-rejects a different brand, and:
   - both valid GTINs and they differ → `barcode_conflict`, **persisted only when
     `score >= MEDIUM or size_state is not False`** (`plausible`), which is why
     the rejected set is 39,588 and not millions;
   - both valid GTINs equal → accepted `barcode_verified`;
   - a hard conflict (bundle, variant, form, size conflict, numbers conflict) →
     **not persisted at all**, for a NEW pair;
   - below `RULE_SCORE` (0.86) → **not persisted at all** for a new pair;
   - otherwise pending, for the rules to settle.
4. An edition family fan-out: an offer with no barcode can also match our
   variants that differ only by country edition.

**What the incremental-skip logic needs from stored rejected rows.** Two things,
and only two:

1. `existing_matches` (`list_matches_for_store`) is keyed by
   `(own_variant_id, store_id, offer_id)` so a candidate is UPDATEd rather than
   INSERTed, and so a decision a person already made is preserved
   (`reconcile_candidate`). The rejected population matters here only in that its
   KEYS must be present.
2. `_stale_pending_rows` scans the same map for rows in state `pending` that this
   scan did not touch, and rejects them. That reads `state`, `reviewed_by`,
   `system_undone_at` and `evidence.name.score` — it never reads a row in state
   `rejected`.

So the matcher needs rejected rows' **keys and state**, not their evidence JSON,
and not their `decision_detail` / `review_note` prose.

### `product_intel_review_decisions` and its FK

- `match_id UUID NOT NULL REFERENCES product_intel_matches(id) ON DELETE CASCADE`
  (migration 036).
- The 37,862 rows are one row per **system rule decision** (reviewer_kind =
  `'system'`, `reviewer_id` the all-zero sentinel) plus a smaller set of human
  decisions. `evidence_snapshot` copies the match's evidence at decision time,
  which is the bulk of each row.
- They grow **per scan**, not per candidate: `apply_auto_rules_to_rows` appends an
  audit row for each row a rule newly decides. Because the current guard rewrites
  every row but `_already()` keeps a repeated identical decision from writing a
  second audit row, the growth per scan is proportional to how many rows newly
  changed state — but a scan that flips rows back to pending through
  `reconcile_candidate` can make them re-decidable later, so it is not strictly
  monotone.

### Does any view show `barcode_conflict` or `name_*` rejections?

- **`barcode_conflict`**: yes, in two places, both bounded.
  - the Review Queue, for rows that are `pending` with reason
    `barcode_conflict` (a human question), and
  - the Price Comparison expansion, as the `candidates_rejected` COUNT for one
    product (never as rows).
- **`name_weak` / `name_medium` / `name_strong` rejections**: no view renders
  them. They appear only as the `recent_decisions` summary counts in the review
  route, which reads `decision_detail`/`reason` for the newest 500 decided rows —
  a count, not the rows themselves.

This is the basis for option B below: a rejected `name_*` row is read by the
matcher for its KEY and its STATE, and by nothing else in the product.

---

## c) Options to store less per row

Savings are computed from the owner's numbers: rejected 67 MB of which 48 MB is
evidence, avg rejected row 1,264 B, avg row 801 B without evidence, 1,635 B
full. `pgstextsize` of the JSON is what dominates a rejected row.

### Option A — `VACUUM FULL` only. No schema change.

Reclaims the 149 MB of free space. Expected: table 214 MB → ~80–85 MB (74 MB live
plus fill factor), total 259 MB → ~125 MB. Saves **~135 MB**.
Nothing changes about how the table grows back: without the 5(a) guard, the next
full scan rewrites every row again and the file grows again. This is a cleanup,
not a fix. **Lock: ACCESS EXCLUSIVE for the whole rewrite** — on 57k rows that is
seconds, not minutes, but the table is unreadable meanwhile.

### Option B — rejected rows keep a compact reason code instead of the evidence JSON.

Keep the row, its key and its state (so the matcher and the FK are untouched),
but stop storing the 1.2 KB JSON on rows whose state is `rejected`.

- Rejected evidence today: **48 MB** of the 67 MB the rejected rows hold.
- A rejected row without evidence: 801 B instead of 1,635 B, so the 55,548
  rejected rows go from ~67 MB to ~44 MB of live data.
- Immutable substitution: `full − evidence = 801 B` and `full − 801 B = 834 B` of
  evidence, so live data goes from **74 MB to ~26 MB**.
- After the rewrite: a ~26 MB table plus the existing ~45 MB of indexes, i.e.
  **~71 MB** for the whole table where it is 259 MB today. Saves **~188 MB**.

Risk: `auto_rules._score` reads `evidence.name.score`. A rejected row whose
evidence was dropped can no longer be re-scored, and `apply_rules` on a rejected
row can only ever ACCEPT it — a path that needs the score. So option B needs the
score preserved: a `name_score` numeric column, not the whole JSON.

**Recommendation: B with a `name_score` column**, not B-raw. The 48 MB is real,
the matcher's need is one float, and `product_intel_review_decisions` already
keeps the full `evidence_snapshot` for every decision — so the evidence is not
lost from the system, only from the match row that no longer reads it.

### Option C — delete rejected rows outright.

Saves the whole ~67 MB. **Rejected**: it changes matcher behaviour (a deleted
pair is re-generated and re-decided as new on the next scan, and a person's
rejection is lost), and this step explicitly must not do that.

### Chosen: Option A first, then B with `name_score`, and the 5(a) guard in code.

Reasoning: A is reversible, needs no application change, and immediately buys
~135 MB against a 500 MB limit. B is the durable fix but it changes what a row
stores, so it should ship after the guard stops the table growing back — otherwise
the same rewrite happens again next scan.

---

## d) The two scripts

Both are in `backend/db/` and are for manual use. Neither is wired into anything.
Each states its lock duration, its peak extra disk, the run order, a backup step
and a rollback.

| | A: `product_intel_vacuum_full.sql` | B: `product_intel_slim_matches.sql` |
| --- | --- | --- |
| what | `VACUUM FULL` the matches table and the 47 MB decisions table | build a slimmer copy (same rows, rejected evidence compacted), rebuild indexes/constraints/FKs/grants/RLS, swap by RENAME |
| peak extra disk | **~1× the table: 214 MB** for the rewrite | **~110 MB** — the ~26 MB slim table, ~45 MB rebuilt indexes, and the exports |
| fits in the ~101 MB headroom? | **no** | yes |
| lock | ACCESS EXCLUSIVE for the *whole* rewrite | normal MVCC read during the build; ACCESS EXCLUSIVE only for the RENAME (ms) |
| reversible | yes — it is the same table, and a failed rewrite is discarded | yes — the swap is one transaction, and the old table is renamed, not dropped |
| saves | ~135 MB | ~188 MB |

**The FK finding.** The audit table's foreign key is a reference to a table OID,
not a name. After renaming `product_intel_matches` → `..._old` and
`..._matches_new` → `product_intel_matches`, the FK still points at the OLD table
until it is dropped and re-created. Script B does that inside the same transaction
as the swap, and verifies it in step 7e. Without that step, dropping `_old` would
fail and the 37,862 audit rows would validate against obsolete data.

**The view finding, and the second OID trap.** `public.product_intel_matches_live`
is a VIEW, and a view also binds to a relation OID rather than a name. If it
existed across the swap it would go on reading the table that becomes
`..._matches_old` — serving stale numbers that look healthy. Script B therefore
DROPs it inside the swap transaction (step 6a) and step 10 requires
`product_intel_egress_views.sql` to be run afterwards to re-create it. The two
FUNCTIONS in that file are `LANGUAGE sql` and late-bound, so they need nothing.

**The third trap: object names.** Renaming a table does not rename its
constraints or indexes, and index names are unique per schema. The old table keeps
`product_intel_matches_pkey`, `..._queue_idx` and the rest until they are renamed
away, which is why the script does 6d (old table releases the names) before 6e
(the new table takes them back inside the same transaction). Step 8b re-checks the
full list and RAISEs if any original name is missing.

**Peak-disk warning against the 500 MB limit.** The database is 399 MB of 500 MB,
so only ~101 MB is free. A `VACUUM FULL` of a 214 MB table needs a NEW 214 MB
file alongside the old one and will FAIL on disk exhaustion. That is why both
scripts open with an export/backup step, and why B is the recommended first move:
it writes only the bytes it keeps.

The real peak for B is **OLD + NEW coexisting**: the ~259 MB old table and its
indexes are not freed until the manual drop, so the loop adds ~71 MB (26 MB table
+ 45 MB new indexes) on top, taking usage to roughly 470 MB of 500 MB. Check the
dashboard figure immediately before step 4 and abort below ~85 MB of headroom.

**Neither brings the space back to the plan until step 9 drops the old table** —
the swap alone renames, it does not release. Script B therefore banks nothing
until that final, separate, manual step.

**Run B only after the Step 1 guard is deployed.** The guard stops a re-scan
rewriting unchanged rows. Without it the next scan re-inflates all 55,548 rejected
rows' evidence and the rewrite is wasted. The script's header says this too.

---

## What I could not verify

- Whether `pgstattuple_approx`'s 116–1,457 dead tuples is from the same scan or
  from an autovacuum that ran between; the free-space figure is what matters and
  it is the owner's.
- The exact per-row JSON size difference between `name_weak` and
  `barcode_conflict` rows: the owner gave one average (1,264 B) for all rejected
  rows.
- Whether any Supabase-side logical replication or point-in-time recovery feature
  would retain the pre-rewrite file and therefore not return the space to the
  plan's accounting. `VACUUM FULL` returns space to the database; whether the
  PLAN's 500 MB counts the database file or the quota is not something I can read
  from this repository.
- The real cost of the 5(a) guard on scan duration: it removes ~57,582 tuple
  writes, so it should be faster, but I have not measured it against production.
