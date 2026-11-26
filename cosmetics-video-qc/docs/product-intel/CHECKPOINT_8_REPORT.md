# Product Intel — CHECKPOINT 8 report

Branch `feature/product-intel`, pushed. No merge, deploy, fly command, wake or
schedule. Every change is Product Intel code, a Product Intel table, or
documentation.

## A. Snapshot version hardening

`data_version` was a hash of the newest timestamp in five tables, so a DELETE
changed nothing. Fixed with a single-row epoch.

- **Migration 042** `product_intel_data_epoch` (id=1, epoch, reason, bumped_at),
  seeded at 1, RLS on, no policies, anon/authenticated revoked, service_role
  granted. Applied; `applied_migrations` 39 → 40 at that point.
- `data_version` now includes `epoch:N`.
- Bumped by: the worker at the end of every scan (all terminal statuses), the
  barcode backfill when it writes, the cleanup script in the deleting
  transaction, review decisions, scan stop, and a blocked enqueue.
- **Every terminal status verified:** parametrised test runs `process_job` for
  `complete`, `partial`, `stopped`, `failed` and `blocked`; the epoch moves
  5→6 in each.
- **Delete-then-bump verified:** with an unchanged epoch the version does not
  move (the bug), and after the bump it does.
- **Writer coverage:** a test walks every module and script that writes
  `product_intel_*` rows and fails if one does not bump the epoch. It caught two
  real gaps during this pass (`queue.py` blocked-enqueue and stop paths), which
  were fixed.
- 12 epoch tests and 10 version tests pass.

## B. Prices: compact snapshot, client-side filter

**Migration 043** `product_intel_price_snapshots` (one row per trust mode; a
separate table because 040's `kind` CHECK is fixed and altering it is not
additive). Same data_version, lazy write-through, live fallback.

Payload is **column-oriented**: one header list plus one value array per row,
store UUIDs replaced by their index, enum sets encoded to single characters,
and `search`/`family_key` recomputed on the client with the same functions. The
rows are derived from the exact server rows (`buildPriceRows`), so they cannot
drift.

| Metric | Strict | Expanded |
| --- | ---: | ---: |
| Rows | 1,239 | 1,239 |
| Raw payload | **396 KB** | **430 KB** |
| Gzipped | **94 KB** | 105 KB |
| Limit | 500 KB | 500 KB |

**Equivalence:** 14 filter/sort combinations × 2 trust modes = **28/28
identical** against the server path (`PRICE_EQUIVALENT`), comparing every field
the parent table renders. Combos: default, gap desc, gap LKR, brand, name desc,
our price desc, offer count desc, status matched, status excluded, position
cheaper, minimum gap 10, page 2 size 25, stock + edition, brand + free text.

Client timing on the real payload (median / p95 over 20 runs):

| Operation | Median | p95 |
| --- | ---: | ---: |
| Decode payload | 10.7 ms | 24.7 ms |
| Filter (status / brand / gap / text) | 0.0–0.3 ms | ≤ 0.5 ms |
| Sort (gap / name / price) | 0.1–0.4 ms | ≤ 1.1 ms |
| Page slice | 0.1 ms | 0.2 ms |
| Full filter+sort+page | **0.0 ms** | 0.0 ms |

Target was under 100 ms: met with three orders of magnitude to spare. Cold
Prices is one request for ~396 KB instead of 36 round trips.

## C. Design fixes

All eight items addressed; `DESIGN_REVIEW.md` has before/after per item.

2. Tab strip: right-edge fade that hides at the end, and the selected tab
   auto-scrolls into view.
3. Brand Presence 390 px: kept the matrix (it is a real row-by-column
   comparison) and added a visible sideways-scroll hint. A card-per-brand design
   was rejected because it loses the column comparison that is the point of the
   tab.
4. Price Changes below 700 px: one card per event.
5. Price Comparison: card breakpoint raised to 900 px.
6. Price Comparison 1440: shell widened to 1560 and table minimum reduced to
   1,040 px; Unit price and Confidence fully visible.
7. Review evidence on mobile: clipped to its card with fixed layout and wrapped
   cells.
8. Scan history below 700 px: one card per scan.

The visual matrix was re-run: **9/9 pass at 1440, 820 and 390**, zero body
horizontal overflow. It caught two regressions I introduced (a 5 px store-bar
overflow and a 478 px review-table overflow); both fixed.

Screenshots: 31 PNGs, 6.84 MB, **not committed** (`screenshots/` is ignored).
Compressed WebP zip: **`E:\kilo-tmp\product-intel-screenshots.zip` (1.05 MB)**.

## D. Deployment readiness (docs and checks only)

1. **Fly runbook** added to `WORKER_ISOLATION.md` §8a: build, create a 512 MB
   Machine, exact `fly machine run` with env **names only**, start, logs, health
   check, how to confirm the existing worker is unaffected, and rollback.
2. **Sizing evidence** (`scripts/sample_worker.py`, 1 s sampling):

| Run | Wall | Peak RSS | Avg RSS | Avg CPU | Peak CPU |
| --- | ---: | ---: | ---: | ---: | ---: |
| cosmetics.lk scan + matching | 15 s | 90.0 MB | 77.7 MB | 10.8% | 60.9% |
| watsans.lk tracked (246 pages) | 472 s | **150.5 MB** | 111.5 MB | 25.6% | 98.4% |

A `shared-cpu-1x` 512 MB Machine holds the 150.5 MB peak at about **29%** of
memory, under the 60% target. The worker is network-bound: average CPU is a
quarter of one core.

3. **Queued-with-no-worker** is now explicit in two places: a persistent page
   banner ("A scan is queued and waiting for a Product Intel worker. Automatic
   start-up is off… Nothing is lost.") and the progress dialog ("Queued —
   waiting for a Product Intel worker…"). Both were verified by the first-scan
   Playwright flow.
4. **Build sizes** (`npm run build` succeeds; `scripts/compare_product_intel_build.mjs`
   against a clean `origin/main` build):

| Metric | Baseline | Now | Delta |
| --- | ---: | ---: | ---: |
| Server + static files | 433 | 527 | +94 |
| Server + static bytes | 3.56 MB | 5.88 MB | +2.33 MB |
| **Product Intel subset** | 0 | 92 files | **+0.25 MB** |
| Product Intel route bundles | — | 13 files, 13.2 KB | — |

   The 2.08 MB that is not Product Intel is `.nft.json` trace files (about
   300 KB each) that Next emits for **every** existing route in this build; no
   Product Intel code is in them. There is no new npm dependency.
5. **Merge readiness**: `docs/product-intel/PR_DESCRIPTION.md` lists the three
   files changed outside Product Intel paths (`NavLinks.jsx`, `.env.example`,
   the migration-number test), migrations 032–043 with the reverse rollback
   order, the two settings keys, and what users see after merge.

## E. Row counts

Existing tables unchanged from CHECKPOINT 7 except `applied_migrations`
39 → 41 (migrations 042 and 043). `settings` 6, `competitors` 67,
`scraper_runs` 514, `competitor_posts` 1,901, `post_metric_snapshots` 2,405,
`videos` 25, `reports` 23, `usage_events` 148.

Product Intel now: stores 17, own_products 1,239, own_variants 1,244,
offers 16,539, matches 18,947, events 9, read_urls 171, scans 44,
store_scans 44, scan_jobs 43, snapshots 3, **price_snapshots 0** (populated on
the first strict/expanded Prices request), **data_epoch 1**, spend 0,
thumbnails 0.

## Test counts

| Suite | Count |
| --- | --- |
| Backend | **1,882 passed / 6 skipped** |
| Frontend unit | **1,017 passed** |
| Frontend lint | 0 errors / 116 warnings |
| Playwright | **371 passed** |

`ruff` clean.

## Commits (pushed)

```
86f12f5 docs(product-intel): fly runbook, worker sizing and build-size tooling
9b2cd8b fix(product-intel): tab strip, mobile cards, review evidence and price column width
69f3f86 feat(product-intel): compact price snapshot with client-side filtering
c7ee412 feat(product-intel): data epoch so deletes and rewrites invalidate snapshots
```
