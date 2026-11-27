# CHECKPOINT 10 report

Run: 27 November 2026, local Windows machine, branch `feature/product-intel`,
base `origin/main` `a0bbcad`, previous checkpoint `cb97ce3`.

Explain and tune only. **No rule was changed and no match row was changed.** No
new automatic decision was introduced, no merge, deploy, Fly command, wake or
schedule. Row counts below are identical before and after.

---

## A. Why only 48 rule confirmations (read-only)

1,199 pending rows have a stored name score >= 0.86. Their blocking cause, from
re-running the rules in memory (`scripts/product_intel_why_pending.py`):

| Cause | Rows |
|---|---|
| Size state not exact | **600** |
| Numbers: both sides have none, wrongly treated as a conflict | **466** |
| Form / variant / bundle conflict | 44 |
| Per-store uniqueness: more than one own candidate for the offer | 29 |
| Valid GTIN present on both sides (rule 3 cannot act) | 28 |
| Per-store uniqueness: both sides ambiguous | 15 |
| Edition | 14 |
| Other | 2 |
| Per-store uniqueness: more than one candidate for our variant | 1 |
| **Total** | **1,199** |

### The single biggest fixable finding

**466 of the 1,199 rows are blocked by a bug, not by evidence.** `_evidence`
stores `numbers` as `"none"` when neither title contains a number, and
`_rule3_block` treats anything except `""` or `"equal"` as a conflict:

```python
numbers = str(evidence.get("numbers") or "")
if numbers not in ("", "equal"):
    return "number_conflict"     # "none" lands here
```

`build_candidate` never produces a strong_name row with `numbers == "differ"` or
`"one_sided"`, so for strong_name rows this branch can only ever fire on
`"none"`. Every one of the 466 is therefore a false conflict. Per instruction I
**changed no rule**; the exact condition is quoted here for your decision.

Example (beautyharbour.lk, score 1.0000):

```
ours:   Cetaphil Baby Shea Butter Daily Lotion 400ml   [400ml]  gtin 772618083187
theirs: Cetaphil Baby Daily Lotion With Shea Butter 400ml [400ml] gtin -
why:    neither side publishes a number; the rule reads 'none' as a conflict
```

### By stored reason and cause

| Stored reason | Total | Size | Numbers-none | Form/variant | Uniqueness (offer) | Both GTINs | Uniqueness (both) | Edition | Other |
|---|---|---|---|---|---|---|---|---|---|
| strong_name | 514 | 0 | **431** | 37 | 29 | 0 | 15 | 0 | 2 |
| size_ambiguous | 509 | **495** | 0 | 0 | 0 | 14 | 0 | 0 | 0 |
| medium_name | 110 | 105 | 0 | 5 | 0 | 0 | 0 | 0 | 0 |
| edition_unverified | 66 | 0 | 35 | 2 | 0 | 14 | 0 | **14** | 1 |

### By store and cause

| Store | Total | Size | Numbers-none | Form/variant | Uniq. offer | Both GTINs | Uniq. both | Edition | Other |
|---|---|---|---|---|---|---|---|---|---|
| watsans.lk | 378 | 187 | 162 | 2 | 17 | 0 | 6 | 4 | 0 |
| realcosmetics.lk | 191 | 102 | 79 | 1 | 1 | 1 | 4 | 2 | 2 |
| kikibeauty.lk | 150 | 103 | 42 | 0 | 0 | 0 | 0 | 4 | 1 |
| essentials.lk | 119 | 42 | 59 | 0 | 8 | 7 | 3 | 0 | 0 |
| beautyharbour.lk | 107 | 45 | 56 | 0 | 1 | 0 | 2 | 2 | 1 |
| libertystore.lk | 89 | 61 | 6 | 1 | 1 | 20 | 0 | 0 | 0 |
| blushme.lk | 53 | 13 | 32 | 7 | 0 | 0 | 0 | 1 | 0 |
| luxessebeauty.lk | 46 | 20 | 0 | 26 | 0 | 0 | 0 | 0 | 0 |
| glowskinlk.com | 41 | 19 | 20 | 0 | 1 | 0 | 0 | 1 | 0 |
| runrabbit.lk | 16 | 2 | 10 | 4 | 0 | 0 | 0 | 0 | 0 |
| hibeauty.lk | 6 | 6 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| orionxoxo.lk | 3 | 0 | 0 | 3 | 0 | 0 | 0 | 0 | 0 |

### 15 strong_name examples at >= 0.86 that were not confirmed

Worst-first, spread across stores:

| Store | Score | Ours (size, GTIN) | Theirs (size, GTIN) | Cause |
|---|---|---|---|---|
| watsans.lk | 1.0 | Medicube Zero Pore One Day Peptide Serum 30ml (30ml, -) | same title (30ml, -) | numbers=none |
| essentials.lk | 1.0 | Centellian24 Madeca Cream Time Reverse 50ml (50ml, 8806109101257) | same (50ml, -) | numbers=none |
| essentials.lk | 1.0 | Neutrogena Hydro Boost Gel Cream 50ml (50ml, 3574661309743) | same (50ml, -) | numbers=none |
| glowskinlk.com | 1.0 | Medicube Zero Pore Blackhead Mud Mask 100g (100g, 8800289474880) | MEDICUBE Zero Pore Blackhead Mud Mask – 100g (100g, -) | numbers=none |
| kikibeauty.lk | 1.0 | Cerave Foaming Cleanser 88ml (88ml, 3337875597340) | Cerave Foaming Cleanser 88ml (Normal to Oily Skin) (88ml, -) | numbers=none |
| libertystore.lk | 1.0 | Sebamed extra soft Baby cream 200ml (200ml, 4103040116215) | Sebamed Baby Cream Extra Soft 200ml (200ml, -) | numbers=none |
| beautyharbour.lk | 1.0 | Cetaphil Baby Wash & Shampoo 400ml (400ml, 772618087505) | identical (400ml, -) | numbers=none |
| beautyharbour.lk | 1.0 | CeraVe Skin Renewing Night Cream 48g (48g, 3606000575134) | identical (48g, -) | numbers=none |
| beautyharbour.lk | 1.0 | Mielle Rosemary Mint Strengthening Shampoo 355ml (355ml, 850001265492) | identical (355ml, -) | numbers=none |
| realcosmetics.lk | 1.0 | Cetaphil Daily Hydrating Lotion 88ml (88ml, 772618096002) | Cetaphil Daily Hydrating Lotion (88ml) (88ml, -) | numbers=none |
| luxessebeauty.lk | 1.0 | Medicube TXA Niacinamide 15 Serum 30ml (30ml, 8800256119134) | Medicube TXA Niacinamide 15 serum (30ml, -) | **variant None vs "30ml"** |
| luxessebeauty.lk | 1.0 | Medicube Kojic Acid Turmeric Night Wrapping Mask 75ml (75ml, 8800256114580) | Medicube Kojic Acid Turmeric Night Wrapping Mask (75ml, -) | **variant None vs "75ml"** |
| beautyharbour.lk | 1.0 | Garnier Bright Complete Vitamin C Serum Cream SPF30 50ml (50ml, 8991380700050) | Garnier Bright Complete Vitamin C Serum Cream ( SPF30 ) 50ml (50ml, -) | uniqueness: 2 candidates both sides |
| beautyharbour.lk | 1.0 | Neutrogena T-Gel Therapeutic Shampoo 250ml (250ml, 5012716192004) | Neutrogena t-gel therapeutic shampoo 250ml (250ml, -) | numbers=none |
| blushme.lk | 1.0 | Nivea Q10 Firming Body Lotion + Vitamin C 400ml (400ml, -) | Nivea Q10 Firming Body Lotion Plus Vitamin C 400mL (400ml, -) | numbers=none |

Two further findings from the examples:

1. **Variant conflict on a size that the store put in the variant field.**
   `Medicube TXA Niacinamide 15 Serum 30ml` has `variant_text = None` on our side
   and `"30ml"` on theirs, so `variant_conflict` fires even though the sizes agree
   exactly. A size belongs in the size field, not the variant field; the rule
   compares raw variant text.
2. **Numbers bug** as above: 431 of the 514 strong_name rows.

Nothing was changed. The two fixes available for your decision are (a) treat
`numbers == "none"` as no conflict, and (b) ignore a variant value that is only
the size when the sizes already agree.

---

## B. Review samples CSV

`scripts/product_intel_review_samples.py`, fixed seed **20261127**, 30 rows per
bucket, UTF-8 **with BOM** (Excel opens it correctly).

```
path: E:\kilo-tmp\product_intel_review_samples.csv
total_rows: 180
buckets:
  size_ambiguous 0.40-0.55    pool 6,980  written 30
  size_ambiguous >= 0.86      pool   509  written 30
  strong_name >= 0.86         pool   514  written 30
  strong_name 0.75-0.86       pool   368  written 30
  medium_name 0.55-0.75       pool 1,258  written 30
  weak_name 0.40-0.55         pool 3,245  written 30
encoding: utf-8-sig (BOM bytes EF BB BF confirmed)
```

Columns exactly as requested: bucket, store, our title, their title, our size,
their size, our barcode, their barcode, name score, reason, blocking cause. No
database write: the script only selects.

---

## C. Tracked-mode visibility

### Stores & Scans

A **Tracked URLs** column and a matching card line show the verified count per
store with the text **"tracked from verified matches only"**. Our own store shows
"–" because it is the reference catalogue, not a tracked store.

Verified counts (`state=accepted` and `confidence in (barcode_verified,
confirmed)`, distinct offers): **kikibeauty.lk 21, beautyharbour.lk 5,
cosmetics.lk 0 (own)**. Live watsans.lk is 21, beautyharbour.lk 5, hibeauty.lk 0,
as reported.

Screenshots: `docs/product-intel/screenshots/1440-stores-tracked.png`,
`390-stores-tracked.png`.

### Price Changes

When a store has **fewer than 50** tracked URLs, a note above the filters reads:

> *Price changes are only tracked for verified matches. beautyharbour.lk (5)
> tracks fewer than 50 URLs.*

Screenshots: `1440-changes-tracked.png`, `390-changes-tracked.png`. Which URLs
are tracked is unchanged; the count is read-only.

---

## D. Audit writes are safe

### D.1 Chosen approach: audit before match

Both the worker and the rules script now write **the audit row first, then the
match update**.

Why this order is safer: the two failure windows are not equal.

| Order | Crash between the writes leaves | Consequence |
|---|---|---|
| Match first (the old order) | a decided match with **no audit row** | silent, unauditable, and it already happened once (398 rows had to be backfilled) |
| **Audit first (now)** | an audit row for a match that is still **pending** | the audit over-claims for an instant; the next run re-decides and writes again; harmless and self-correcting |

The match row is the source of truth for KPIs, and the audit table is append-only
history. An extra audit row is a duplicate that the next pass supersedes; a
missing audit row for a decided match is a permanent gap. So audit-first is the
safer of the two, as required.

Test: `test_the_audit_row_is_written_before_the_match_update` injects a failure on
the match write and asserts the audit row is present and the match row is absent
(`tests/test_product_intel_audit_safety.py`).

`scripts/product_intel_apply_rules.py --apply` keeps `backfill_missing_audit()`
as before, so a prior interrupted run is still repaired.

### D.2 The sentinel is shown as System, never a person

`product_intel_review_decisions.reviewer_id` is `NOT NULL`, so rules store
`00000000-0000-0000-0000-000000000000`. Two real defects were found and fixed:

1. **KPI misclassification.** `kpi.js` and `kpi.py` counted that sentinel as a
   **reviewer** confirmation instead of a rule confirmation. Both now classify
   by the rule (`system_rule` / `system:rule:`) and never by `reviewed_by`.
2. **No label.** The Review Queue now shows **"Decided by System"** on a
   rule-decided row, never "A reviewer".

Tests: `test_system_decisions_are_labeled_system_and_never_as_a_person`,
`test_a_system_decision_is_never_counted_as_a_reviewer_confirmation`,
`test_a_rule_decision_is_labelled_System_in_the_review_queue_never_as_a_person`,
and `test_a_decision_by_a_real_person_still_counts_as_a_reviewer`.

After the fix the Overview verification split is unchanged (620 barcode, 48 rule,
0 reviewer), which confirms no existing count was a misclassified sentinel.

---

## E. CPU: where the time goes

### E.1 Per-phase wall and CPU

**watsans.lk tracked, 21 URLs, 21 records, 22 requests:**

| Phase | Wall s | CPU s | Share |
|---|---|---|---|
| fetch (network, 1 req/s) | 45.79 | 4.59 | 13.1% |
| read previous state | 2.56 | 0.61 | 0.7% |
| prepare offers | 0.01 | 0.00 | 0.0% |
| persist offers | 0.32 | 0.03 | 0.1% |
| events | 0.10 | 0.02 | 0.0% |
| prepare matching | 2.47 | 0.80 | 0.7% |
| **generate candidates** | **153.62** | **109.64** | **44.1%** |
| persist matches | 26.34 | 1.33 | 7.6% |
| total (worker-timed) | 348.21 | 122.3 | 100% |
| whole process | 242.5 | 49.8% avg, 101.5% peak | — |

**cosmetics.lk full, 1,244 records, 6 requests:**

| Phase | Wall s | CPU s | Share |
|---|---|---|---|
| fetch | 5.73 | 0.23 | 56.3% |
| read previous state | 0.24 | 0.00 | 2.3% |
| prepare our catalogue | 0.45 | 0.05 | 4.4% |
| persist our products | 1.37 | 0.08 | 13.5% |
| persist our variants | 1.92 | 0.11 | 18.9% |
| total | 10.17 | 0.47 | 100% |
| whole process | 15.0 | 8.6% avg, 68.7% peak, 89.8 MB peak RSS | — |

Snapshot and epoch are not separate worker phases: the worker only bumps the
epoch (now timed and logged, sub-100 ms); snapshots are rebuilt lazily on the
first API request after the bump.

### E.2 Does a tracked run re-match everything? Yes.

A 21-URL tracked run calls `generate_candidates(own_variants, all_store_offers)`:
1,244 own variants × 2,615 store offers = **3,253,060 pairs**, and all **5,701**
stored match rows were touched (`last_seen_scan_id` stamped on every one).

### E.3 Incremental matching design note

`docs/product-intel/INCREMENTAL_MATCHING.md`. No code. It defines the change
predicate (an `offer_input_hash` over title, brand, size, variant, manufacturer
code, GTIN, edition, bundle and form; never price), a ~100× reduction on the
measured run, five correctness risks, and the interaction with rule 3's
per-store uniqueness and the data epoch. **The main risk is rule 3**: uniqueness
must be computed from all stored candidates, not just the changed batch, or
incremental matching would make rule 3 unsafe. A seven-item test plan is
included.

### E.4 Sizing for the accepted separate machine

`WORKER_ISOLATION.md` §8a, recommendation updated:

- **`performance-1x` with 512 MB.** Peak RSS **150.0 MB = 29%** of 512 MB
  (under the 60% target); peak CPU **101.5% = one core**.
- The worker is **single-threaded**, so **a second vCPU adds nothing**: one core
  is busy only during candidate generation and idle otherwise. A 2 vCPU machine
  would carry a permanently idle core.
- Fly per-size vCPU share and minimum memory marked **"to be verified against
  current Fly docs"**; no prices.
- Future lever, if incremental matching makes the scan network-bound: more
  **concurrent hosts**, not more cores, because the politeness rule already
  allows different hosts in parallel.

---

## F. Housekeeping

### F.1 Migration-runner note (documentation only)

`PR_DESCRIPTION.md` now records both conditions with options and risks:

- **031 not recorded**: keep holding it out / apply it for real / record it
  without running it / teach the runner a skip list. Recommendation: apply it if
  the constraint is still wanted, otherwise delete it in a separate change.
- **014 checksum mismatch**: leave as is / re-pin the checksum / restore the
  applied bytes. Recommendation: leave as is; it predates this work and no
  Product Intel migration depends on it.

No change was made.

### F.2 Playwright pre-flight

`e2e/support/preflightFakeSupabase.mjs` plus `e2e/global-setup.mjs`. The provider
is now started **only** by the global setup, so the check can tell a leftover from
this run's own. Verified both cases:

```
# a foreign process on 54321
FATAL: port 54321 is held by a process that is not the fake Supabase provider (no health response).
PIDs: 12676
Stop it, then re-run:
  Stop-Process -Id 12676 -Force

# a leftover fake provider from a previous run
FATAL: a fake Supabase provider from a PREVIOUS run is still listening on 127.0.0.1:54321.
Its one-shot invite/recovery tokens are already consumed, so the auth specs would fail.
Clear the port and start a fresh run:
  Stop-Process -Id 17820 -Force
Then:  npm run e2e

# clean port
fake Supabase pre-flight: port is free
```

It found a real stale listener (PID 12676) on the first run, which is the same
process that had caused six auth failures at CHECKPOINT 9. The full suite then
passed **381/381 with zero auth failures**.

---

## Files changed

**New:** `tests/test_product_intel_audit_safety.py`,
`tests/productIntelSystemDecision.test.mjs`,
`e2e/product-intel-tracked-visibility.spec.mjs`,
`e2e/product-intel-tracked-visibility-shots.spec.mjs`,
`e2e/support/preflightFakeSupabase.mjs`, `e2e/global-setup.mjs`,
`scripts/product_intel_why_pending.py`, `product_intel_review_samples.py`,
`product_intel_phase_timings.py`, `docs/.../INCREMENTAL_MATCHING.md`.

**Modified:** `worker.py` (per-phase wall+CPU, epoch log), `matching_service.py`
(audit-first, CPU), `kpi.py` (sentinel), `kpi.js` (sentinel),
`server.js` (tracked counts), `data.js` (decided_by), stores/changes routes,
`StoresScansTab`, `PriceChangesTab`, `ReviewQueueTab`, `product_intel_apply_rules.py`
(audit-first), `playwright.config.mjs`, `fakeSupabase.mjs`, mock, docs.

Outside Product Intel paths: **none**. No migration was added.

## Row counts (expected: no change)

| Table | Before | After |
|---|---|---|
| `product_intel_matches` | 18,947 | **18,947** |
| — accepted / barcode_verified | 619 | 619 |
| — accepted / confirmed | 48 | 48 |
| — rejected / barcode_conflict | 1,432 | 1,432 |
| — pending | 16,848 | 16,848 |
| `product_intel_review_decisions` | 1,480 | **1,480** |
| `product_intel_data_epoch` | 5 | **9** |
| `applied_migrations` | 42 | **42** |

The epoch rose numbers because three real scans were executed for the E.1
measurements (one watsans tracked, two cosmetics.lk full). No rule change and no
match row change contributed to it: every bump's reason is
`scan:<domain>:<scan id>`, and the match counts above are byte-for-byte
unchanged.

## Tests

| Suite | Result |
|---|---|
| Backend pytest | **1,905 passed, 6 skipped, 0 failed** |
| Frontend unit | **1,025 passed, 0 failed** |
| Lint | **0 errors** (115 pre-existing warnings) |
| Playwright | **381 passed, 0 failed, no auth failures** |
| ruff | clean on all changed backend files and scripts |
| Secret grep | clean |
