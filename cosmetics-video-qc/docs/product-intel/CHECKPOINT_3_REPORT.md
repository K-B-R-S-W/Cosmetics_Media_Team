# Product Intel — CHECKPOINT 3 report (Phase F + migrations)

Branch: `feature/product-intel`
Base `origin/main`: `a0bbcad`
Phase F is built. Migrations 032-037 are applied to the approved production
Supabase project. No Fly command, deploy, wake call, schedule or hosting change
was made. Phase G has not started.

## 1. Migration pre-flight and application

### 1.1 Pre-flight

`db.migrate` scanner on 032-037:

```
migration_032_product_intel_stores.sql destructive= [] non_idempotent= []
migration_033_product_intel_scans.sql destructive= [] non_idempotent= []
migration_034_product_intel_catalog.sql destructive= [] non_idempotent= []
migration_035_product_intel_events.sql destructive= [] non_idempotent= []
migration_036_product_intel_matching.sql destructive= [] non_idempotent= []
migration_037_product_intel_spend.sql destructive= [] non_idempotent= []
```

A second static pass checked every `ALTER TABLE`, `INSERT`, `UPDATE`, policy,
`DROP`, `TRUNCATE` and `ADD CONSTRAINT` statement: all targets are new
`product_intel_*` tables, no existing table is altered or written, and all
creates are idempotent. Result: `PREFLIGHT_OK`.

### 1.2 Application, one at a time

The approved runner `python -m db.migrate --apply` was the only DB writer. Each
file was made visible to the runner by itself, applied, then checked read-only
before the next file.

- 032 applied: `product_intel_stores`.
- 033 applied: scans, store scans, scan jobs, claim RPC.
- **034 first attempt failed** with `UndefinedColumn: column "brand_key" does
  not exist` and rolled back. Cause: `product_intel_own_variants` declared the
  `brand_key` index but not the column. I stopped, fixed the new-table
  definition (inside Product Intel only), added a regression test, and reapplied.
  No down file was run and no partial 034 object remained.
- 034 reapplied: own products, own variants, offers, thumbnails.
- 035 applied: events.
- 036 applied: matches, review decisions, aliases, exclusion rules, brand
  listings.
- 037 applied: spend ledger.

Post-apply verification after each step: every new table exists, `relrowsecurity
= true`, there are no policies, `anon` and `authenticated` have no SELECT, and
`service_role` has SELECT. The claim function exists.

### 1.3 Ledger state

`032` through `037` are `applied/applied`. `migration_031_prediction_status_unavailable.sql`
is still `not recorded / unknown`; it was deliberately held out because it is not
part of this approval and the scanner flags it with `ADD CONSTRAINT`.
`migration_014` still shows the pre-existing checksum mismatch. Neither was
touched.

### 1.4 Row counts before/after

Exact counts from the production project (read-only count script):

| Table | Before | After |
| --- | ---: | ---: |
| settings | 6 | 6 |
| competitors | 67 | 67 |
| analysis_jobs | 17 | 17 |
| scraper_runs | 514 | 514 |
| competitor_check_runs | 16 | 16 |
| competitor_posts | 1901 | 1901 |
| competitor_reports | 10 | 10 |
| reports | 20 | 20 |
| findings | 64 | 64 |
| post_metric_snapshots | 2405 | 2405 |
| usage_events | 122 | 122 |
| videos | 22 | 22 |
| applied_migrations | 29 | 35 |

Automated comparison of every existing table except the ledger:
`EXISTING_TABLE_DIFFS {}`.

New Product Intel rows:

| Table | Rows |
| --- | ---: |
| `product_intel_stores` | 17 |
| `product_intel_brand_aliases` | 3 |
| `product_intel_exclusion_rules` | 6 |
| all other `product_intel_*` tables | 0 |

No competitor, settings, Analyzer, scraper or report row was written.

## 2. Phase F files

### Shared libraries
- `frontend/src/lib/productIntel/constants.js` — tabs, statuses, trust, reasons, event labels.
- `.../text.js` — brand keys, sizes, family keys, unit price, editions.
- `.../format.js` — LKR/percent/gap/age/date formatting, status tones.
- `.../kpi.js` — JS record-status partition, available offers, KPI identities, store bars.
- `.../filters.js` — URL filters, sort, pagination and review ordering.
- `.../review.js` — barcode-first/strong-last ordering, decision and audit rows, evidence table.
- `.../scanPlan.js` — store scopes, deadlines, estimates, validation, summaries.
- `.../data.js` — Supabase loaders and row builders for all tabs.
- `.../scanQueue.js` — enqueue/stop/finalise; wake stays disabled.
- `.../server.js` — server-side data bundles.
- `.../api.js` — client fetch helpers.

### API routes
`overview`, `prices`, `brands`, `changes`, `review`, `review/[id]`, `stores`,
`scans`, `scans/[id]`, `scans/[id]/stop`, `scans/estimate` under
`frontend/src/app/api/product-intel/`. All are behind the existing middleware
authentication. Review and stop use `getCurrentUser().id` only; no email or name
is rendered or stored in the audit trail. The scan API returns
`wake.enabled = false`; no wake call is made.

### Page and components
`frontend/src/app/product-intel/page.jsx` plus `OverviewTab`,
`PriceComparisonTab`, `BrandPresenceTab`, `PriceChangesTab`, `ReviewQueueTab`,
`StoresScansTab`, `ProductIntelHeader`, `ScanDialog`, `ScanProgressDialog`,
`StopProductScanDialog`, `MatchTrustControl`, `HowMatchingWorks`, `StoreChip`,
`ProductThumb`. `NavLinks.jsx` received exactly one added entry, after Competitor
Intel and before Settings. `CompetitorPicker.jsx` was not modified.

### Tests and docs
- New unit tests: KPI, filters, review, scan plan, data builders.
- New Playwright flows: first scan, price check, brand investigation, review,
  failed store, URL state, mobile cards.
- `UI_UX_SPEC.md`: added Strong name to the Review Queue reason list and the
  Strict/Expanded explanation.
- `WORKER_ISOLATION.md`: exact operator deploy/env/verification/rollback steps.

## 3. Test counts

| Point | Backend | Frontend unit | Lint | Playwright |
| --- | --- | --- | --- | --- |
| Before Phase F (after E) | 1828 passed / 6 skipped | 968 | 0 errors, 115 warnings | 356 |
| After Phase F | 1829 passed / 6 skipped | 998 | 0 errors, 115 warnings | 363 |

The backend +1 is the migration regression test added when the 034 column
defect was fixed. The frontend +30 are 24 pure Product Intel tests + 6 data
builder tests. Playwright +7 are the new Product Intel flows. `npm run build`
passes. No existing test count dropped.

## 4. What the UI shows without thumbnails

Every product/offer image slot uses `ProductThumb`, an initials placeholder with
the same dimensions. Nothing is hotlinked and no S3 path exists. The UI is fully
usable without images; the placeholder is deliberately visually quiet so it does
not look like a broken image.

Options for the next checkpoint:
1. Keep placeholders (current; zero storage/cost).
2. In Phase G, store matched-product thumbnails in a local folder and serve them
   through an authenticated local API (no bucket).
3. Later, if approved, a DEV bucket with presigned GETs. No production bucket is
   enabled in any phase.

## 5. Deviations and known gaps

1. **Responsive tables.** Price Comparison and Stores & Scans switch to
   expandable cards below 700 px; Price Comparison filters collapse behind a
   Filters control. The Brand Presence matrix and Price Changes table scroll
   horizontally with a sticky first column rather than converting every row to a
   card. Review stacks vertically.
2. **Brand Page/Menu Only** has a data table and UI state but no extractor
   currently writes `product_intel_brand_listings`; the state will remain absent
   until that cheap listing read is implemented.
3. **How matching works** is a modal dialog rather than a side drawer.
4. **No thumbnails** and **no Product Intel wake** are deliberate per your
   decisions.
5. `migration_031` remains unapplied/unrecorded; it needs a separate decision.

No merge, schedule, deploy, Fly wake or hosting change was made. The branch is
ready for CHECKPOINT 3 review; Phase G has not started.
