# Product Intel — CHECKPOINT 7 report

Branch `feature/product-intel`, HEAD `d01051b`, pushed. No merge, deploy, fly
command, wake or schedule. Every change is Product Intel files or new
Product Intel tables.

## A. Confirmations

1. **Store bars by id** — `frontend/tests/productIntelKpi.test.mjs` now has
   "store bars are keyed by store id even when health arrives out of order": the
   same two stores passed in reverse health order still produce the correct
   `s1` and `s2` bars. The old positional bug is covered.
2. **A no-product page never causes a removal** — rule in
   `backend/product_intel/events.py`: when building removal candidates, an offer
   whose `source_url` is in the scan's `read_urls` (fetched, 200, no product) is
   skipped, so `missing_full_scans` never increments and no `removed_product`
   event is written. Test:
   `test_a_no_product_url_never_creates_a_removal_event` (two Complete scans,
   offer untouched, 0 events).
3. **`kpi.py` purpose** — it is a test-only oracle: searched, it is imported
   only by `backend/tests/test_product_intel_kpi.py`. It is not imported by any
   production module. It is now cross-checked against the shipped implementation:
   `backend/tests/test_product_intel_kpi_parity.py` runs the Python oracle and
   the real JavaScript `kpi.js` on one fixture and asserts identical totals,
   coverage, price position and index in **strict and expanded**, and a second
   test fails if production code ever imports the oracle.
4. **Broad `except Exception` audit**

| File | Line | What it guards | Logged / recorded |
| --- | --- | --- | --- |
| `worker.py` | job-control refresh | stop/cancel state read | `logger.warning(..., exc_info=True)` |
| `worker.py` | heartbeat write | metric only | `logger.warning(..., exc_info=True)` |
| `worker.py` | heartbeat cleanup | exit path | `logger.warning(..., exc_info=True)` (was silent; fixed) |
| `worker.py` | transient write retry | retries only transient, re-raises | `logger.warning` each attempt |
| `worker.py` | per-store scan failure | one store never kills the worker | `logger.exception` + store result `status=failed`, errors on the scan |
| `repository.py` | bulk retry | transient only | re-raises; caller logs |
| `repository.py` | duplicate job | business result, not an error | returned as `None` |
| `repository.py` | duplicate event | business result | returned as `None` |
| `polite_http.py` | transport boundary | returns `FetchResult(error_class=...)` | recorded on the store scan |
| `polite_http.py` | stream read | returns `FetchResult(error_class="read")` | recorded on the store scan |
| `apify_fallback.py` | cap lookup | a missing settings row means the default cap | default returned; no error to log |
| `backfill_barcodes.py` | fatal run error | never crash a long run silently | `stats["fatal"]` in the final report |

## B. Client data layer

`frontend/src/lib/productIntel/cache.js` (new, no dependency): stale-while-
revalidate, in-flight de-duplication, cancel of the previous key's request,
20-entry bound, per-entry age, `invalidate(prefix)`.

- Tabs stay lazy: first paint is Overview with the skeleton; a cached tab paints
  from cache with no loading flash (`useCachedResource` only sets `loading` when
  there is nothing to show).
- Prefetch scheduler (`usePrefetchScheduler.js`): first page of each other tab,
  one at a time, `requestIdleCallback` with a timeout fallback, paused when
  `document.hidden` or `navigator.connection.saveData`, and stopped after any
  failure. It never requests page 2 on its own.
- Version polling (`version.js` + `api/product-intel/version`): 60 s while
  visible, backoff on failure, invalidate only when the token changes. Scan
  completion and review decisions invalidate immediately.
- "updated Ns ago" + Refresh in the header (`RefreshIndicator.jsx`); a background
  refresh never replaces visible rows with a spinner.

### B.6 Background traffic (measured, `product-intel-traffic.spec.mjs`)

| Window | Requests | Bytes |
| --- | ---: | ---: |
| Visible, first 60 s | 9 (overview, stores, prices, brands, changes, review, 3 version) | 17,227 |
| Hidden, 60 s | **0** | 0 |
| Visible, next 60 s | 2 (version only) | 54 |

## C. Server snapshots (migration 040) and version indexes (041)

`product_intel_snapshots(kind, trust_mode, data_version, payload, computed_at)`,
unique on `(kind, trust_mode)`, RLS on, no policies, anon/authenticated revoked,
service_role granted. Kinds: `overview` (KPIs + store bars + gaps + changes) and
`brand_presence`.

- Lazy write-through: a matching `data_version` returns the snapshot; otherwise
  the route computes exactly as before, tries to store, and returns regardless.
  A failed write is swallowed; the page cannot break.
- `data_version` = hash of the newest finish/update across scan results, matches,
  review decisions, exclusion rules and brand aliases. Four header-only reads.
  Tests cover each of the five inputs changing the token, a same-input repeat,
  a backwards timestamp and empty tables.
- KPI logic stays in JavaScript; Python owns nothing here.
- **Equivalence: 0 diffs** in strict and expanded
  (`scripts/compare_product_intel_snapshot.mjs` prints `SNAPSHOT_EQUIVALENT`).
- The version probe needed indexes: `matches.updated_at` took about 1.5 s per
  poll, so migration 041 indexes the three sorted columns. Probe is now
  87–199 ms warm.
- Prices and Review keep the Step 1 paged loaders; Prices is reported below.

## D. Measurements

Overview, three warm passes after C:

| Pass | Version probe | Overview | Source | Payload |
| --- | ---: | ---: | --- | ---: |
| 1 | 584 ms (cold) | 186 ms | snapshot | 95.9 KB |
| 2 | 117 ms | 112 ms | snapshot | 95.9 KB |
| 3 | 100 ms | 116 ms | snapshot | 95.9 KB |

Prices (Step 1 loaders): **2.0, 2.1, 2.2, 3.2 s** across four warm passes;
141 KB. Still above the 2 s target, driven by 36 Supabase round trips whose
latency swings 4x between passes. Per C.6 this is reported, not extended:
Prices is a full-catalogue table with server-side filters, so the next honest
option would be a second snapshot kind or a paged server filter, which is a new
decision.

Cold vs warm, per route:

| Route | Before CP7 (cold/warm) | Now (warm) | Payload |
| --- | --- | ---: | ---: |
| overview | 2.6–33.9 s | 0.11–0.19 s | 96 KB |
| prices | 2.2–3.7 s | 2.0–3.2 s | 141 KB |
| brands | 1.6 s | snapshot on the plain first page | 81 KB |
| review | 2.3–2.9 s | unchanged | 81 KB |
| changes | 1.6 s | unchanged | 8 KB |
| stores | 0.37 s | unchanged | 72 KB |

Supabase round trips: overview 1 (snapshot) + 4 (version) + 1 (stores) + 1
(version poll owner); prices 36; brands 1 (snapshot) or 36; review 21; changes 9;
stores 3.

## E. Playwright and design

Full suite **371 passed**. New Product Intel visual run
(`product-intel-visual.spec.mjs`) captures 31 screenshots at 1440, 820 and 390 px
for six loaded tabs plus loading, empty, error, three dialogs and an expanded
price row, and asserts: no console errors, no failed Product Intel request, no
body horizontal overflow, no unlabelled control, no control outside the viewport,
and visible focus after Tab.

One real bug found and fixed: the Overview store-bar grid overflowed the body by
5 px at 390 px. Everything else is in `docs/product-intel/DESIGN_REVIEW.md`
(open issues: mobile tab strip has no overflow affordance; Brand Presence and
Price Changes keep sideways-scrolling tables; 820 px price table cuts its last
column; 390 px evidence and scan-history tables are cramped).

Screenshots total **6.78 MB**, so they are **not committed**. `screenshots/` is
in `docs/product-intel/.gitignore`. A compressed WebP set is zipped at
`E:\kilo-tmp\product-intel-screenshots.zip` (1.03 MB).

## F. Row counts

Existing tables unchanged from the start of CP7 except `applied_migrations`
37 -> 39 (migrations 040 and 041).

Product Intel: stores 17, own_products 1,239, own_variants 1,244, offers 16,539,
matches 18,947, events 9, read_urls 171, scans 42, store_scans 42, scan_jobs 41,
**snapshots 2**, spend 0, thumbnails 0, review_decisions 0.

`EXISTING_TABLE_DIFFS`: `applied_migrations` only. `settings` is 6 (no Product
Intel heartbeat row while no worker runs), `competitors` 67, `scraper_runs` 514,
`post_metric_snapshots` 2405, `videos` 25, `reports` 23, `usage_events` 148.

## Test counts

| Suite | Count |
| --- | --- |
| Backend | **1,868 passed / 6 skipped** |
| Frontend unit | **1,015 passed** |
| Frontend lint | 0 errors / 116 warnings |
| Playwright | **371 passed** |

`ruff` clean.

## Files changed

Backend: `db/migration_040_*`, `db/migration_041_*`,
`product_intel/{events,worker}.py`, tests `test_product_intel_worker.py`,
`test_product_intel_kpi_parity.py`, `test_migrate_reviewed.py`, fixture
`kpi_parity_scenario.json`.

Frontend: `lib/productIntel/{cache,version,snapshots,api}.js`,
`app/api/product-intel/version/route.js`, `overview/route.js`, `brands/route.js`,
`app/product-intel/{page,OverviewTab,PriceComparisonTab,BrandPresenceTab,PriceChangesTab,ReviewQueueTab,StoresScansTab,ProductIntelHeader,RefreshIndicator,useCachedResource,usePrefetchScheduler}`,
tests `productIntel{Cache,Snapshot,Kpi}.test.mjs`, e2e
`product-intel-{visual,traffic}.spec.mjs`, mock support, scripts
`compare_product_intel_snapshot.mjs`.

Docs: `DESIGN_REVIEW.md`, `design-checks.json`, `.gitignore`,
`scripts/product_intel_screenshots_zip.py`.

## Commits (pushed)

```
d01051b test(product-intel): visual matrix, traffic bound and design review
2866c63 feat(product-intel): version token, lazy snapshots and version indexes
85d9b97 feat(product-intel): swr cache, idle prefetch, version polling and refresh age
56f956d fix(product-intel): no removal from a no-product page; bar and KPI parity tests
```
