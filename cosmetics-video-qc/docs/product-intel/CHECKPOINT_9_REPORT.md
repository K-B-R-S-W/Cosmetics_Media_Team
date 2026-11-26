# CHECKPOINT 9 report

Run: 27 November 2026, local Windows machine, branch `feature/product-intel`,
base `origin/main` `a0bbcad`.

Strict only, automatic review rules, Review Queue clean-up, design polish and CPU
sizing are built. Nothing is merged, deployed, woken or scheduled. No Fly command
was run, no Fly file was changed, and the existing worker is untouched.

---

## A. Strict only (Expanded removed)

**Code removed.** `MatchTrustControl.jsx` is deleted. `ProductIntelHeader` no
longer takes trust props, `page.jsx` has no trust state or `setTrust`, both tabs
lost their Expanded banner, `TRUST_MODES` is replaced by a single
`MATCH_MODE = { id: "strict", label: "Verified only" }`, and
`acceptsMatch(match)` no longer takes a mode. `kpi.js` and `kpi.py` compute the
same numbers for any `trust_mode` value.

**Old bookmarks.** `?trust=expanded` is read nowhere. It cannot select a mode and
cannot error. Tested: loading
`/product-intel?tab=prices&trust=expanded&brand=cerave&status=matched&pageSize=25`
renders the page, keeps the filters, and shows no trust control; choosing a tab
drops the parameter.

**Snapshot cleanup.** Only the `expanded` rows were deleted, then the epoch was
bumped, in one transaction:

```
before: product_intel_snapshots 3, product_intel_price_snapshots 0
expanded rows: product_intel_snapshots 1, product_intel_price_snapshots 0
deleted:       product_intel_snapshots 1, product_intel_price_snapshots 0
after:         product_intel_snapshots 2, product_intel_price_snapshots 0
epoch: 3 -> 4
```

`trust_mode = 'strict'` is the only value written. Migrations 040/043 CHECK
constraints were not altered.

**Overview.** A single line states the basis and the verification mix, for
example: *"Based on 2 of 2 stores with verified matches. 668 verified matches:
620 barcode, 48 confirmed by rule, 0 confirmed by a reviewer. Only verified
matches count here."* The store section lists verified matches per store.

**"How matching works" dialog.** Rewritten in plain words: barcode first; two
different valid barcodes mean not the same product; a name match of 86% or higher
with no conflicts is confirmed automatically; everything else is reviewed by a
person; price is never used. It says "checked by the team" and quotes no sample
size or accuracy figure. The 72.8% figure and the Strict/Expanded paragraph are
gone from the dialog and from `UI_UX_SPEC.md`.

**Docs updated:** `UI_UX_SPEC.md` §5.4/§5.4a/§5.5 and the acceptance list,
`WORKER_ISOLATION.md` §8a–8c, `PR_DESCRIPTION.md`.

**Tracked mode.** Tracked URLs now come from verified matches only
(`state=accepted` and `confidence in (barcode_verified, confirmed)`), verified by
`test_tracked_urls_require_a_verified_match`. Counts before and after:

| Store | Before (accepted + strong/manufacturer pending) | After (verified only) |
|---|---|---|
| watsans.lk | 257 | **21** |
| beautyharbour.lk | 91 | **5** |
| hibeauty.lk | 0 | **0** |

The before column is what an Expanded-style rule would have tracked. The after
column is what the single mode tracks now.

---

## B. Automatic review rules

**Migration 044** (`product_intel_system_decisions`), additive only, applied one
at a time with 031 held out of the runner exactly as before and restored
immediately:

- `product_intel_review_decisions.reviewer_kind` (`CHECK (human|system)`),
- `product_intel_review_decisions.system_rule`,
- `product_intel_review_decisions.undone_at`,
- `product_intel_matches.system_rule`,
- three partial indexes.

`reviewed_by` on the matches table is UUID and `reviewer_id` on the decisions
table is `NOT NULL` UUID, so `'system:rule:<name>'` cannot be stored there
without a destructive type change. A system decision therefore stores
`reviewer_kind='system'`, `system_rule='<name>'`, the sentinel reviewer UUID
`0000…0000`, and a note. That is documented in `auto_rules.py`.

**Rules implemented** in `backend/product_intel/auto_rules.py`, wired into
`matching_service.py` so every new or changed candidate is decided on write:
rule 1 rejects differing valid GTINs, rule 2 leaves equal GTINs as
`barcode_verified`, rule 3 confirms with the full condition set at
`RULE_SCORE = 0.86`. Human rows and undone rows are never touched. Price is never
read (`test_rule_selection_never_reads_a_price`).

**Bug found and fixed during the dry run.** The uniqueness test counted each own
variant across all stores, so a product listed in 12 stores looked ambiguous in
every one; rule 3 confirmed only 11 rows. Counting per store raised it to 48.
`test_uniqueness_is_counted_per_store_not_across_stores` locks this.

**Dry run output (before anything was written):**

```
rule_score 0.86
before: pending 18328, accepted 619
rule1_auto_reject: 1432
rule3_auto_confirm: 48
rule3_ambiguous_left_pending: 45
skipped_human_decided: 0
skipped_undone: 0
rule1_score_distribution: { "gte_0.86": 220, "0.75_0.86": 312, "lt_0.75": 900 }
```

Rule 1 rejections by store include essentials.lk 477, libertystore.lk 418,
realcosmetics.lk 9. The 25 highest-scoring rule 1 rejections are all
`score 1.0` pairs whose valid barcodes genuinely differ, for example:

| Ours | Theirs | Our GTIN | Their GTIN |
|---|---|---|---|
| Neutrogena Hydro Boost Gel Cream 50ml | Neutrogena Hydro Boost Gel Cream 50ml | 3574661309743 | 062600633644 |
| Medicube Collagen Jelly Cream 110ml | Medicube Collagen Jelly Cream | 8800256118991 | 8800256112227 |
| Nivea Firming Q10 Plus Vitamin C Body Lotion 400ml | NIVEA Q10 Plus Vitamin C Firming Body Lotion – 400ml | 4005808237470 | 4005900512178 |
| OGX Biotin and Collagen Shampoo 385ml | OGX Biotin & Collagen Shampoo 385ml | 022796976703 | 022796936707 |

**Applied** in batches (398, 31, 430, 378, 243 rows), audit rows inserted, then
the epoch bumped 4 → 5:

```
updated 1082 (accepted 36, rejected 1046) + 398 audit backfilled from an interrupted insert
after: pending 16848, accepted 667, rejected 1432
```

The first apply attempt wrote match rows and then failed inserting audit rows
because `reviewer_id` is `NOT NULL`. The fix stores the sentinel UUID, and
`backfill_missing_audit()` inserted the 398 audit rows that had been missed, so
every decided row has exactly one audit row: 1,432 + 48 = 1,480.

**Live matches by confidence and reason, before and after:**

| | Before | After |
|---|---|---|
| accepted / barcode_verified | 619 | 619 |
| accepted / confirmed | 0 | **48** |
| rejected / barcode_conflict | 0 | **1432** |
| pending / name_strong | 1033 | 985 |
| pending / name_medium | 5334 | 5334 |
| pending / name_weak | 10436 | 10436 |
| pending / barcode_verified | 93 | 93 |
| **total** | 18,947 | 18,947 |

**Writer coverage.** `test_every_writer_of_product_intel_rows_bumps_the_epoch_or_is_read_only`
now also ignores `sys.path.insert`, so a read-only report script is not a false
positive while a real write still fails the test. The rule script bumps the
epoch.

---

## C. Review Queue after the rules

- Every existing reason is kept, with a count per reason in the dropdown
  (for example "Barcode conflict (1432)"), and barcode conflicts stay first.
- A **Decided by rules** view lists system decisions with the rule and note, and
  an **Undo this rule decision** button. Undo returns the row to pending with
  reason `re_review`, writes a human audit row, stamps the system audit rows
  `undone_at`, and bumps the epoch. The rules skip a stamped pair forever.
- Playwright coverage in `product-intel-review-rules.spec.mjs`: reason counts,
  barcode-first order, the decided view with its count, undo returning the row to
  pending, and no trust control anywhere.

**Pending queue composition** (`scripts/product_intel_queue_composition.py`):

```
pending_total 16848
by reason: size_ambiguous 10771, weak_name 3245, medium_name 1599,
           strong_name 882, edition_unverified 351
```

| Reason | <0.40 | 0.40–0.55 | 0.55–0.75 | 0.75–0.86 | ≥0.86 |
|---|---|---|---|---|---|
| size_ambiguous | 3 | 6,980 | 2,531 | 748 | 509 |
| weak_name | 0 | 3,245 | 0 | 0 | 0 |
| medium_name | 0 | 95 | 1,258 | 136 | 110 |
| strong_name | 0 | 0 | 0 | 368 | 514 |
| edition_unverified | 2 | 133 | 83 | 67 | 66 |
| **total** | **5** | **10,453** | **3,872** | **1,319** | **1,199** |

The largest group, `size_ambiguous` at 10,771, is dominated by 0.40–0.55 pairs
whose titles disagree on size. That is the group to decide on next.

---

## D. Design polish

| Item | Result |
|---|---|
| 1. Stock events show the transition | "Sold out" now shows **In stock → Out of stock** in the table and the mobile card; no "LKR 0 (0.0%)". Unit-tested. |
| 2. Friendly labels | `In stock` / `Out of stock` everywhere; scan dates replace raw ids, with the id in a tooltip and in Scan history |
| 3. Brand Presence at 390 px | One card per brand listing each store's `in stock / products`, matrix kept at wider widths, hint hidden where the cards replace it |
| 4. Dev badge | Hidden for the screenshot run only, via injected CSS in the capture helper; asserted that no Strict/Expanded control appears |
| 5. Visual matrix | **9/9 pass**, 31 screenshots, zero overflow at 1440/820/390 |

Screenshot zip: **`E:\kilo-tmp\product-intel-screenshots.zip`** (WebP, ready to
upload). The PNG folder stays untracked.

---

## E. CPU profile and Fly size

**E.1 Profile**, one real 482,172-byte watsans product page, 20 iterations:

| Phase | ms/page | Share |
|---|---|---|
| `parse_jsonld_page` total | 6.22 | 100% |
| `strip_tags` (whole page) | 4.90 | **77%** |
| `_json_blocks` (JSON-LD, supplies every field) | 0.30 | 5% |
| `visible_stock` | 0.50 | 8% |
| `_offer` | 0.25 | 4% |

Three cheaper alternatives were implemented and measured. **None was both faster
and equivalent, so the parser is unchanged:**

| Candidate | Speed | Equality |
|---|---|---|
| Skip tag interiors while scanning | 3.81 ms (slower) | ✗ `<div class="out of stock">In stock</div>` differs |
| Strip only the prefix before the first phrase | 4.65 ms (slower) | ✓ equal, but the first phrase is at byte 319,636 |
| Lowercased tag scan | 4.77 ms (slower) | ✓ equal on that page, slower |

Parse is 6.2 ms of a 105 s store scan: not the bottleneck. Avoiding `strip_tags`
only when JSON-LD supplies stock is the real saving, and is a behaviour change
that was not worth taking without your decision.

**E.2 Re-measured**, same watsans tracked shape:

| | Wall | Peak RSS | Avg CPU | Peak CPU |
|---|---|---|---|---|
| Before (this checkpoint's earlier run) | 472 s | 150.5 MB | 25.6% | 98.4% |
| Now (21 verified URLs) | **111.1 s** | **150.1 MB** | **53.0%** | **101.5%** |

**E.3 Sizing.** `WORKER_ISOLATION.md` §8a now compares (a) a second process on
the performance machine and (b) a separate Product Intel machine, with memory and
CPU headroom, auto-stop during a 77-minute scan, blast radius, and effect on the
existing idle exit, reaper and heartbeat. **Recommendation: (b) a separate
Machine**, because memory is not the constraint (150 MB of 4 GB) and (a) would
keep the existing worker's machine alive for 77 minutes and let a Product Intel
OOM or CPU spike affect Analyzer jobs. Fly CPU figures are marked "to be verified
against current Fly docs"; no prices are stated.

**E.4 Deploy order** in §8b: step 1 upgrade the existing worker alone (edit only
`fly.worker.toml`'s `[[vm]]`), verify an Analyzer job and the heartbeat, roll back
by restoring the block; step 2, only then, add `fly.product-intel.toml` and one
Product Intel Machine, with the exact commands and rollback. No new schedule and
no Vercel change.

**E.5** Nothing about how the existing worker starts was changed.

---

## Files changed

New: `migration_044_*` (up/down), `product_intel/auto_rules.py`,
`api/product-intel/review/[id]/undo/route.js`,
`tests/test_product_intel_auto_rules.py`,
`e2e/product-intel-review-rules.spec.mjs`,
`tests/productIntelDesignPolish.test.mjs`,
`scripts/product_intel_apply_rules.py`, `product_intel_counts.py`,
`product_intel_drop_expanded_snapshots.py`, `product_intel_queue_composition.py`.

Deleted: `frontend/src/app/product-intel/MatchTrustControl.jsx`.

Modified: matching/KPI/repository/queue modules and their tests, the five tabs,
the header, the dialog, `page.jsx`, `api.js`/`data.js`/`server.js`/`constants.js`/
`review.js`, four API routes, the mock, three specs, `UI_UX_SPEC.md`,
`WORKER_ISOLATION.md`, `PR_DESCRIPTION.md`, `design-checks.json`.

Outside Product Intel paths: **none**. `NavLinks.jsx` was already changed in an
earlier checkpoint; this checkpoint did not touch it.

## Row counts

| Table | Before | After |
|---|---|---|
| `product_intel_matches` | 18,947 | 18,947 |
| `product_intel_review_decisions` | 0 | **1,480** |
| `product_intel_snapshots` | 3 | 2 (expanded row removed) |
| `product_intel_price_snapshots` | 0 | 0 |
| `product_intel_data_epoch` | 3 | **5** |
| `applied_migrations` | 41 | **42** |

No existing non-Product-Intel table changed.

## Tests

| Suite | Result |
|---|---|
| Backend pytest | **1,898 passed, 6 skipped, 0 failed** |
| Frontend unit (`node --test`) | **1,021 passed, 0 failed** |
| Frontend lint | **0 errors** (115 pre-existing warnings) |
| Playwright | **374 passed**; the 6 auth failures were a stale fake-Supabase listener on port 54321, and the auth spec alone passes **17/17** after stopping it |
| ruff | clean on changed backend files |

Secret grep across every changed and new file: **SECRET_GREP_CLEAN**.
