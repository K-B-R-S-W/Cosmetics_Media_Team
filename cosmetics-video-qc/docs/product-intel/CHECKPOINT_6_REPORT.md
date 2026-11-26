# Product Intel — CHECKPOINT 6 report

Branch `feature/product-intel`, pushed. No merge, deploy, fly command, schedule,
wake or thumbnail fetch. Production Supabase via `backend/.env` only.

## A. Data clean-up (approved, exactly those two sets)

`scripts/cleanup_product_intel_stale.py` (new, dry-run by default):

- dry run counted the stale subset: 150,398. The approved figure was 149,660, a
  0.49% difference, inside the 1% tolerance, so it proceeded.
- debug products confirmed to have **0 variants and 0 matches** before deleting.
- deletion by primary key in 5,000-id batches; 30 batches, last one 398 rows.

| Table | Before | After |
| --- | ---: | ---: |
| `product_intel_matches` | 169,335 | 18,937 |
| `product_intel_matches` stale conflicts | 150,398 | 0 |
| `product_intel_own_products` | 1,439 | 1,239 |
| `product_intel_own_products` debug rows | 200 | 0 |

Non-Product-Intel tables: unchanged (`non_product_intel_changed: {}`).
`d2c2728` left in place.

## B. Page load speed

### B.1 What I measured first (before any change)

`frontend/scripts/measure_product_intel_api.mjs` runs the real server modules
per route. Cold, on this machine:

| Route | Total | Rows loaded | Payload |
| --- | ---: | ---: | ---: |
| overview | 33.9 s | 23,968 | 281 KB |
| prices | **failed** (`canceling statement due to statement timeout`) | — | — |
| brands | 8.2 s | 19,076 | 81 KB |
| review | 29.8 s | 41,870 | 80 KB |
| changes | 7.7 s | 19,006 | 6.8 KB |
| stores | 0.31 s | 85 | 75 KB |

The cause was confirmed, not assumed:

1. Every route called `loadKpiData`, which loaded `select *` (including the full
   `evidence` JSON) for the whole table, sequentially, 1,000 rows at a time.
2. `loadMatches` alone timed out at 28 s.
3. **`MAX_ROWS=60000` did truncate real data**: 169,335 matches existed, so every
   KPI route silently used 60,000 and the "before" match count was 186 instead
   of 505. The old KPI output on this data was therefore wrong, not merely slow.

### B.2 Step 1 (no migration)

- column-limited selects (`COLS`) with no evidence JSON in bulk loads;
- one `count` query, then all pages fetched in parallel;
- `evidence` hydrated by id for the rows on the current page only;
- route-specific bundles: `loadPriceData` (no events, no scans),
  `loadOverviewData`, `loadReviewData` (no full-match payload),
  `loadChangesData`; Overview no longer depends on the Price table build;
- Prices returns only the current page (expanding a row fetches its offers from
  `/api/product-intel/prices/[productId]`);
- Review pages the light list, then builds rows for that page only;
- also fixed two silent caps found on the way: a page cannot exceed PostgREST's
  1,000-row limit (a 5,000-row page returned 1,000), and a 1,200-UUID `in_`
  filter exceeded the URL limit (now split).

### B.3 Re-measured (warm, same data, after decompressing)

| Route | Before | After | Payload after |
| --- | ---: | ---: | ---: |
| overview | 33.9 s (truncated data) | 2.6-9.5 s | 96 KB |
| prices | failed | 2.2-3.7 s | 141 KB |
| brands | 8.2 s | 1.6 s | 81 KB |
| review | 29.8 s | 2.3-2.9 s | 81 KB |
| changes | 7.7 s | 1.6 s | 8.4 KB |
| stores | 0.31 s | 0.37 s | 72 KB |

Payload target (<300 KB) is met on every route. **Latency target (<2 s) is not
met**: three repeated `loadPriceData` runs were 2.3 s, 2.2 s, 3.0 s on 18,947
matches and 3,508 offers. Compute is 278 ms; the rest is 36 Supabase round
trips whose latency swings 4x between passes (one run measured the same code at
9.5 s, another at 2.4 s). Per B.4 I stopped here and did not build Step 2.

### B.4 Proposed Step 2 (NOT built, awaiting approval)

A snapshot table the worker rewrites at the end of every scan and after every
review decision:

- migration 040, additive: `product_intel_snapshots(kind, payload JSONB,
  computed_at)`, one row per route payload (overview, prices index, brands,
  review head, changes head);
- the worker and the review route recompute and upsert it; API routes serve it
  in one read (about 50-150 ms);
- staleness trade-off: a request can see data up to one scan old for other
  tabs, and the Review Queue would be one decision behind for other users until
  the rewrite lands. Mitigation: the route also reads the two newest rows of the
  table it mutates, and the UI shows `computed_at`.

### B.5 Frontend

Skeleton while a tab loads; tabs render on demand (each tab mounts its own
fetch); search boxes commit after a 300 ms pause (Enter commits immediately),
so a filter change no longer refetches per keystroke; row offers fetched on
expand.

### B.6 Equivalence

`frontend/scripts/compare_product_intel_legacy.mjs` and
`diff_product_intel_legacy.mjs` run the ORIGINAL loader path (`select *`,
sequential pages, MAX_ROWS 60,000) and the new pipeline on the same data:

```
excluded_ids_equal true legacy 39 modern 39
kpi strict semantic_diffs 0
kpi expanded semantic_diffs 0
review semantic diffs 0
```

Zero semantic differences. The only intentional difference is that bulk review
rows omit the evidence blob (hydrated for the page). One pre-existing defect
surfaced: the old aggregation keyed store bars by array position, which can
attribute a bar to the wrong store; the new one keys by store id.

### B.7 Suites

Backend **1,862 passed / 6 skipped**; frontend unit **999**; lint **0 errors /
115 warnings**; Playwright **363 passed**; `ruff` clean.

## C. watsans.lk and slow custom stores

### C.1 Retry pass

A custom scan retries, once, any URL that failed with a network timeout, at the
same 1-request-per-second spacing, and never retries a block. It reports
`retried_pages`. Live: the repair runs retried 2, 5 and 2 timed-out URLs and
recovered them. Tests: `test_a_timed_out_url_is_retried_once_and_can_reach_complete`,
`test_a_blocked_url_is_never_retried`.

### C.2 "Fetch missing pages" repair (watsans.lk, used now)

`scripts/product_intel_repair.py watsans.lk --apply` enqueues a normal
full-catalogue job with `details.repair`; the worker reads only the sitemap URLs
that have no stored offer, then merges.

| Run | URLs missing | Requests | Duration | Result |
| --- | ---: | ---: | ---: | --- |
| 1 | 173 | 175 | 511 s | 173 fetched, still Partial (pages yield no product) |
| 2 | 172 | 177 | 711 s | 171 retired pages identified |
| 3 | 172 | 174 | 495 s | **Complete, 2,786/2,786 covered** |

Root cause of runs 1-2: watsans has **171 product URLs that return 200 and no
product** (retired pages). Counting stored offers alone could never reach
Complete. Migration **039** (`product_intel_read_urls`, additive) records a URL
read with no product; coverage is now exact.
`product_intel_read_urls` = 171 rows.

watsans.lk is now **Complete full catalogue**: 2,615 offers, 2,786 URLs
covered, 100% price parse on the pages that have a price.

### C.3 Tracked mode

| Store | Tracked URLs | Est. duration |
| --- | ---: | ---: |
| watsans.lk | 246 | 6.8 min |
| beautyharbour.lk | 84 | 2.0 min |
| hibeauty.lk | 0 (no accepted matches yet) | 0 |

Ran once for watsans.lk: **246/246 URLs, 402 s, 9 events** produced (stock and
price changes since the tracked baseline).

### C.4 Concurrency (design only, NOT enabled)

Per-store `max_in_flight`, default 1, 2 for watsans only. Requests must still
START at most once per second per host, so a second in-flight slot only helps
when a page takes longer than 1 s to return: expected watsans gain is roughly
1.6x (about 5,000 s -> 3,100 s), not 2x. Stop immediately on 403/429/CAPTCHA
and fall back to 1 in-flight on any rise in timeouts or 5xx. It changes only
the Product Intel HTTP client; nothing else. Awaiting your approval.

### C.5 Long-scan note

The scan dialog now reads the last local scan duration, falls back to the
measured first-run value, and shows "This is a long scan: watsans.lk (79m 29s)…
over 10 minutes" when any selected store is at or over 10 minutes.

## D. FIRST_RUN_REPORT section 11 updated

See that file: items 1 and 2 marked done with exact counts, watsans now
Complete, `d2c2728` kept, speed target open with the Step 2 proposal,
concurrency awaiting approval.

## Commits (pushed)

```
ecf18de feat(product-intel): skeletons, debounced search and long-scan estimate
d218df3 feat(product-intel): retry pass, missing-page repair and read-URL coverage
38dc3a6 perf(product-intel): column-limited parallel loaders, page-scoped payloads, expand fetch
259dc9e chore(product-intel): approved stale-row cleanup script
```

## Row counts after step A (final for this checkpoint)

Existing tables all unchanged; `applied_migrations` 36 -> 37 (migration 039),
`settings` 6 (no Product Intel heartbeat row while no worker runs).

Product Intel: stores 17, own_products 1,239, own_variants 1,244, offers
16,539, matches 18,947, events 9, read_urls 171, scans 42, store_scans 42,
scan_jobs 41, spend 0, thumbnails 0.

## Files changed

Backend: `db/migration_039_product_intel_read_urls.sql` (+down),
`product_intel/{models,queue,repository,worker}.py`,
`product_intel/extract/custom/{base,beautyharbour,hibeauty,watsans}.py`,
`tests/{test_product_intel_custom,test_migrate_reviewed}.py`.
Frontend: `lib/productIntel/{data,server,api,scanPlan}.js`,
`app/api/product-intel/{overview,prices,prices/[productId],review}/route.js`,
`app/product-intel/{page,OverviewTab,PriceComparisonTab,BrandPresenceTab,PriceChangesTab,ReviewQueueTab,ScanDialog,Skeleton,SearchInput,useDebouncedValue}`,
`tests/productIntelScanPlan.test.mjs`, `scripts/{measure,diff,compare}_product_intel*.mjs`.
Scripts: `scripts/{cleanup_product_intel_stale,product_intel_repair,product_intel_tracked}.py`.
Docs: `FIRST_RUN_REPORT.md` section 11, this report.
