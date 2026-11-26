# Product Intel — FIRST RUN REPORT (Phase G, CHECKPOINT 5)

Branch: `feature/product-intel`, HEAD `07da5e2` (pushed; not merged).
Run date: 26 November 2026, local Windows machine, production Supabase project,
`service_role` from `backend/.env` only. No Fly command, deploy, wake, schedule,
thumbnail fetch or merge was performed. One additive migration (038) was applied;
no row was deleted.

## 1. Headline

- All 17 stores were scanned. 16 are **Complete**, watsans.lk is **Partial**
  (four read timeouts, 93.96% price parse) and needs a re-run.
- Our catalogue: 1,239 products, 1,244 variants, 1,234 barcodes (99.2%),
  1,189 checksum-valid GTINs (95.6%).
- Competitor offers: 16,538. Live match candidates: 18,937 after the conflict
  gate (169,335 rows exist; 150,398 are stale pre-fix conflict rows, see 5.1).
- KPI: Strict coverage **35.3%**, Expanded **54.7%**. Strict price index
  **98.78** on 250 comparable records; Expanded **91.6** on 497.
- Change log: **7 genuine stock events**, 0 price events, 0 removals.

## 2. Write performance (step B)

`cosmetics.lk` took 399 s and 615 s for six requests. That time was not fetch; it
was one-row-per-call upserts. Phase timing was added to every job
(`product_intel_scan_jobs.details.timings`) and logged.

Third `cosmetics.lk` run after chunked upserts (200 rows) and paged reads:

| Phase | Run 1 (row-by-row) | Run 3 (chunked) |
| --- | ---: | ---: |
| fetch (6 requests) | not measured | 5.65 s |
| own products persist | dominated the 399 s | 1.59 s |
| own variants persist | dominated the 615 s run | 1.73 s |
| previous read | — | 0.23 s |
| **total** | **399 s / 615 s** | **9.55 s** |

Run 3 produced the same 1,244 records and **0 events**. Run 2 was slower than run
1 because it wrote more rows per request under a colder connection pool and the
same per-row pattern; both are now irrelevant.

Batch path keeps: bounded transient retry (per chunk), Stop between chunks,
barcode preservation, identical `on_conflict` keys. Tests:
`tests/test_product_intel_bulk.py` (equivalence with the row-by-row path, chunk
boundaries 0/1/199/200/201/400/401, retry per chunk, non-transient not retried,
stop between chunks, idempotent keys, paged reads).

## 3. Own-barcode backfill (step C)

`python -m product_intel.backfill_barcodes`, resumable (a variant with a barcode
is skipped) and stoppable through a stop file.

| Metric | Value |
| --- | --- |
| Product requests | 1,209 (30 products already complete) |
| Duration | 1,421 s (about 24 min) |
| HTTP failures / 404s | 0 / 0 |
| Variants updated | 1,204 |
| Variants still empty | 10 (`BU*` bundle SKUs, one 50 ml BOJ variant, Cetaphil cream, Beauty Consultation) |
| Checksum-valid GTIN | 1,189 |
| Invalid barcode stored | 45 (kept as barcode text, `gtin` null; not used for matching) |
| Fill rate | **99.2%** of 1,244 (v4: 444/450 = 98.7%) |
| Events created | **0** |

## 4. Per-store results (step E)

`pages` is read/attempted. `timings` are the stored per-phase values in seconds.

| Store | Status | Pages | Records | Expected | Price rate | Requests | Duration | errors |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| cosmetics.lk (own) | Complete | 5/5 | 1,244 | — | 99.92% | 6 | 5 s | 0 |
| realcosmetics.lk | Complete | 73/73 | 1,230 | 1,196 | 100% | 74 | 102 s | 0 |
| essentials.lk | Complete | 11/11 | 2,840 | — | 100% | 12 | 12 s | 0 |
| naturalcosmeticslk.com | Complete | 2/2 | 293 | — | 100% | 3 | 2 s | 0 |
| angelsbeauty.lk | Complete | 3/3 | 501 | — | 100% | 4 | 3 s | 0 |
| blushme.lk | Complete | 3/3 | 1,063 | — | 100% | 4 | 3 s | 0 |
| janet.lk | Complete | 1/1 | 154 | — | 100% | 2 | 1 s | 0 |
| luxessebeauty.lk | Complete | 1/1 | 185 | — | 100% | 2 | 1 s | 0 |
| libertystore.lk | Complete | 16/16 | 4,072 | — | 100% | 17 | 17 s | 0 |
| orionxoxo.lk | Complete | 2/2 | 400 | — | 100% | 3 | 2 s | 0 |
| runrabbit.lk | Complete | 1/1 | 468 | — | 100% | 2 | 1 s | 0 |
| lk.spaceylon.com | Complete | 6/6 | 1,616 | — | 100% | 7 | 6 s | 0 |
| glowskinlk.com | Complete | 30/30 | 323 | 313 | 100% | 31 | 44 s | 0 |
| kikibeauty.lk | Complete | 4/4 | 365 | 365 | 100% | 5 | 13 s | 0 |
| beautyharbour.lk | Complete | 386/386 | 378 | 386 | 97.93% | 388 | 552 s | 0 |
| hibeauty.lk | Complete | 36/36 | 36 | 36 | 100% | 38 | 37 s | 0 |
| watsans.lk | **Partial** | 2,782/2,786 | 2,614 | 2,786 | 93.96% | 2,784 | 4,630 s | 4 |

Per-phase timing for the slow stores (fetch dominates, writes are now seconds):

- beautyharbour.lk: fetch 552.5, offers 2.2, matching 38.3, matches 6.5, events 0.7
- watsans.lk: fetch 4,630.5, offers 5.0, matching 117.3, matches 15.2, events 0.1
- libertystore.lk: fetch 17.0, offers 10.5, matching 67.1, matches 15.0

All stores were within expected request counts; no store regressed 2x. No store
returned 403, 429 or a CAPTCHA.

## 5. Bugs and surprising counts

### 5.1 Stale barcode-conflict rows (open, needs your decision)

The first matcher flagged every candidate pair whose two GTINs differed, even
when the names were unrelated. With 3,628 libertystore and 2,435 essentials GTINs
that produced **150,830 conflict rows** (152,103 before the later rescan).

Fixed in `matching.py`: a conflict is only recorded when the pair would otherwise
be plausible (`score >= 0.55`, sizes not contradictory). Under the fixed rule,
**1,171** of those rows survive.

**149,660 stale rows remain in `product_intel_matches`** and inflate the Review
Queue. They are excluded from every number in this report by applying the fixed
rule at read time. I have not deleted them; per your rule that needs approval:

```sql
-- read first
select count(*) from public.product_intel_matches m
 where m.confidence = 'barcode_conflict'
   and not (((m.evidence->'name'->>'score')::numeric >= 0.55)
            and (m.evidence->'size'->>'match') is distinct from 'false');
-- delete, only that stale subset
delete from public.product_intel_matches m
 where m.confidence = 'barcode_conflict'
   and not (((m.evidence->'name'->>'score')::numeric >= 0.55)
            and (m.evidence->'size'->>'match') is distinct from 'false');
```

Until then the Review Queue UI will show these rows.

### 5.2 GTINs are published in the SKU, not `barcode` (fixed)

essentials.lk and libertystore.lk return `barcode: null`; their GTIN is the SKU.
The first run therefore had **zero** competitor GTINs and Strict coverage 0.
v4 line 796 does `sku if valid_gtin(sku) else barcode`; the implementation did it
the other way round. Fixed and rescanned: 2,435 / 2,840 essentials and
3,628 / 4,072 libertystore now carry a GTIN. realcosmetics: 139 / 1,230.

### 5.3 One SKU has a failing check digit (finding, not a bug)

`3600524524261` (Garnier Vitamin C Wash, essentials.lk) is a 13-digit SKU that
fails the GTIN check digit, so it is correctly rejected. The store's other 2,435
SKUs are valid.

### 5.4 Deep-offset pagination timed out (fixed)

`list_matches_for_store` used `offset`. At offset 75,000 on a 77,000-row store
PostgREST cancelled the statement after 2 minutes. Fixed with keyset paging on
`id` plus migration **038** (`product_intel_matches (store_id, id)`), applied with
the approved runner (031 held out as before). Read of 76,850 rows: 127 s before
the index, and every page is now a bounded index scan.

### 5.5 Match writes timed out at 200 rows (fixed)

Match rows carry the full evidence JSON. A 200-row statement exceeded the 2-minute
statement timeout on essentials. Match chunks are now 50; offer/product chunks
stay 200.

### 5.6 A chunked upsert mixed rows with and without `id` (fixed)

PostgREST sent `id = NULL` for the rows without an `id` and rejected the whole
chunk. Every inserted match now gets a UUID.

### 5.7 The feed scan erased a stored barcode (fixed at CP4)

A feed read with an empty barcode overwrote a previously backfilled value. Now
the stored barcode is preserved.

### 5.8 Disk space (operator note)

The Windows temp directory on C: filled (C: had 0 GB free), which killed two
worker runs mid-scan. Windows purged the temp folder automatically; I moved TEMP
to `E:\kilo-tmp` and re-ran. This is the ENOSPC condition your brief warns about.

### 5.9 Debug rows in `product_intel_own_products` (open, needs your decision)

While diagnosing 5.5 I ran a live bulk probe that inserted **200** rows:
`external_product_id` 990000000-990000199, handles `debug-bulk-*`, no variants,
no matches. They are excluded from the backfill and from every count in this
report by handle prefix. They are still in the table:

```sql
select count(*) from public.product_intel_own_products
 where handle like 'debug-bulk-%';   -- 200
delete from public.product_intel_own_products
 where handle like 'debug-bulk-%';
```

That is 1,439 own products in the table versus the true 1,239.

### 5.10 Other observations

- Zero-price offers: 1 (`Neutrogena Body Gel Cream 400ml`, kikibeauty, price 0 in
  the Store API). Kept, excluded from KPIs by the zero-price rule.
- Duplicate variant keys: 0. Duplicate own product titles: 65 pairs, which are
  real duplicate Shopify listings (two variant ids, same title and size).
- Bundle SKUs (35) and bundle-like titles (3) are excluded as designed.
- Sizes: 1,164 of 1,244 own variants and 212 of 365 kikibeaoty offers parse.
- HTMLEntities (`&#038;`) in titles: 23 before CP4, 0 now.
- kikibeauty offers no SKU or GTIN (0/365), by design of its Store API.
- hibeauty.lk has only 36 product URLs, not the 34 in the spec's v4 table (the
  spec's figure is test-time).

## 6. Matching

Runs: all 16 competitors re-matched against our 1,244 variants after the backfill.

| Confidence (live rows) | Count |
| --- | ---: |
| barcode_verified (Strict) | 491 |
| barcode_conflict (pending) | 1,432 |
| name_strong (Expanded) | 930 |
| name_medium | 1,595 |
| name_weak | 3,241 |
| **total live** | **18,937** (stale conflicts excluded) |

| Store | live rows | barcode_verified | conflict | strong | medium | weak |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| essentials.lk | 1,919 | 221 | 477 | 132 | 368 | 721 |
| libertystore.lk | 3,822 | 481 | 946 | 44 | 728 | 1,623 |
| realcosmetics.lk | 2,899 | 10 | 9 | 159 | 884 | 1,837 |
| watsans.lk | 5,691 | 0 | 0 | 347 | 1,847 | 3,497 |
| kikibeauty.lk | 1,507 | 0 | 0 | 85 | 599 | 823 |
| beautyharbour.lk | 1,861 | 0 | 0 | 122 | 530 | 1,209 |
| blushme.lk | 475 | 0 | 0 | 58 | 121 | 296 |
| glowskinlk.com | 283 | 0 | 0 | 32 | 85 | 166 |
| luxessebeauty.lk | 247 | 0 | 0 | 30 | 89 | 128 |
| runrabbit.lk | 116 | 0 | 0 | 16 | 34 | 66 |
| hibeauty.lk | 80 | 0 | 0 | 0 | 33 | 47 |
| orionxoxo.lk | 37 | 0 | 0 | 8 | 15 | 14 |

Strict and Expanded KPI across all stores:

| Metric | Strict | Expanded |
| --- | ---: | ---: |
| All records | 1,244 | 1,244 |
| Excluded | 39 | 39 |
| Eligible | 1,205 | 1,205 |
| Matched | 425 | 659 |
| With an available comparable offer | 250 | 497 |
| Matched, none available | 175 | 162 |
| Could not verify | 780 | 546 |
| **Matching coverage** | **35.27%** | **54.69%** |
| Competitor cheaper / tie / we're cheapest | 122 / 32 / 96 | 306 / 72 / 119 |
| Competitor price index | **98.78** | **91.6** |

Causes: strict `candidate` 564, `store_not_complete` 153,
`edition_unverified` 63; expanded `candidate` 330, `store_not_complete` 153,
`edition_unverified` 63. The `store_not_complete` remainder is watsans.lk only.

Store bars with an available offer: essentials 196, libertystore 222, watsans 201,
realcosmetics 132, beautyharbour 93, kikibeauty 63, blushme 43, luxessebeauty 21,
glowskin 12, runrabbit 9, orionxoxo 4.

Strong-name form-group fix: **holds**. 0 of 930 Strong pairs have a conflicting
product form; 152 pairs overall were demoted to Medium/Weak by the form rule.

### Strong-name barcode agreement versus the earlier 72.8%

**Not computable in this run, and not because of a regression.** By design a
Strong name match only survives when the pair has no usable barcode evidence; if
both sides carried a GTIN it would be barcode-verified or a conflict instead. Of
1,033 Strong pairs, 0 have a competior GTIN and 985 have our GTIN only. The 72.8%
figure measured Strong pairs that *could* be checked against a competitor GTIN;
here only 3 competitor stores publish GTINs and those pairs are classified
earlier in the priority order. Computing it needs a v4-style experiment (name
matches with GTINs on both sides regardless of priority), which I did not invent.

### Review Queue by reason (live)

`size_ambiguous` 10,761 · `weak_name` 3,245 · `medium_name` 1,599 ·
`barcode_conflict` 1,432 · `strong_name` 930 · `edition_unverified` 351.
Edition-unverified cached matches: 1,821.

## 7. Heartbeat (90 minutes, waited through watsans)

Read-only sampler, one sample per minute, 04:11–05:48 UTC (97 samples) while the
watsans worker ran:

- `__system_worker_heartbeat`: present in **98/98** samples, **one unique hash**
  (`23b23813f420b61b`) — never written by Product Intel.
- `__system_product_intel_worker_heartbeat`: 12 unique values, changed 11 times,
  exactly the worker's own key.
- The status-badge logic (`frontend/src/lib/healthService.js`) reads only the
  existing key; its value stayed `worker: stopped`, `status: Error 503`
  throughout, which is the pre-existing production state, unchanged.

## 8. Row counts

Before the full run (verified at CP4) versus after:

| Table | Before | After |
| --- | ---: | ---: |
| settings | 7 | 6 |
| competitors | 67 | 67 |
| scraper_runs | 514 | 514 |
| competitor_posts | 1,901 | 1,901 |
| post_metric_snapshots | 2,405 | 2,405 |
| competitor_check_runs | 16 | 16 |
| competitor_account_snapshots | 413 | 413 |
| competitor_ad_snapshots | 646 | 646 |
| competitor_ads | 493 | 493 |
| competitor_profile_snapshots | 479 | 479 |
| competitor_reports | 10 | 10 |
| findings | 65 | 65 |
| applied_migrations | 35 | 36 |

`EXISTING_TABLE_DIFFS` = `applied_migrations` 35->36 (migration 038, approved
runner) and `settings` 7->6 (the Product Intel heartbeat key removed on worker
exit; the existing `__system_worker_heartbeat` is still present).

Non-Product-Intel tables that moved during the window:
`analysis_jobs` 18->20, `videos` 23->25, `reports` 21->23, `usage_events`
132->148, `prediction_runs` 13->15, `prediction_comparables` 195->225,
`prediction_features` 39->45, `content_embeddings` 12->14, `content_features`
21->23. Their newest rows carry production Fly worker ids and timestamps
06:02, 06:30, 06:36 and 07:04 UTC, i.e. someone used the Analyzer and the Fly
worker during the run. Product Intel code contains no reference to any of these
tables (verified by search); it writes only `product_intel_*` and its own
heartbeat key.

Product Intel rows now: own_products 1,439 (1,239 real + 200 debug, see 5.9),
own_variants 1,244, offers 16,538, matches 169,335 (18,937 live),
events 7, scans 38, store_scans 38, scan_jobs 37, stores 17, spend ledger 0,
thumbnails 0, review decisions 0.

## 9. Events

Seven events, all genuine stock transitions between the baseline scan and the
rescan of the same store, none from failure/partial scans:

- essentials.lk `back_in_stock`: Dr.Rashel Whitening Cleansing Mousse 115ml
- libertystore.lk `sold_out` x5: Jennie Moon Soap, Casa Toscana Hand Cream,
  LA Fresh Hair Wax, L'Oréal EverPure Shampoo, Youtheory Fat Burner
- realcosmetics.lk `back_in_stock`: APLB Collagen EGF Peptide Ampoule

No price events, no discount events, no removals. Removal events require two
consecutive Complete full scans; the second full pass has not happened, so
correctly there are none.

## 10. Test counts

| Suite | Before Phase G | Final |
| --- | --- | --- |
| Backend | 1,838 passed / 6 skipped | **1,858 passed / 6 skipped** |
| Frontend unit | 998 | **998** |
| Frontend lint | 0 errors / 115 warnings | **0 errors / 115 warnings** |

`ruff` clean on everything touched. Playwright was last run at CHECKPOINT 3
(363 passed) and no frontend code changed in Phase G.

## 11. Open items and decisions (updated at CHECKPOINT 6)

1. **Stale conflict rows: DONE.** Approved at CHECKPOINT 5 and deleted through
   `scripts/cleanup_product_intel_stale.py` --apply, 5,000-id batches, count
   before and after: 150,398 removed (0.49% above the approved 149,660, inside
   the 1% tolerance), 0 stale left, `product_intel_matches` 169,335 -> 18,937.
2. **Debug products: DONE.** The 200 `debug-bulk-*` rows were confirmed to have
   0 variants and 0 matches, then deleted; `product_intel_own_products`
   1,439 -> 1,239.
3. **watsans.lk: now Complete.** The repair pass ("fetch missing pages") read the
   172 unread URLs; 171 are retired pages that return 200 with no product, so a
   read-URL table (migration 039) now records them. Coverage 2,786/2,786.
4. **`d2c2728 updateX02`: left as it is**, per decision. It changes one header
   word and was not authored by me.
5. **Strong-name barcode agreement** still needs a dedicated v4-style experiment;
   the priority order makes it unobservable in production data.
6. **Page-speed target not reached** at Step 1: payloads are under 300 KB, but
   two routes take 2.2-3.7 s warm (Supabase latency dominates, not compute).
   Step 2 (snapshot table) is proposed in CHECKPOINT_6_REPORT.md and awaits
   approval; nothing was built.
7. **Concurrency (C.4)** is a design only; `max_in_flight` was not enabled.
