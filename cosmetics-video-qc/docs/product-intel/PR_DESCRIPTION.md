# Pull request: Product Intel (RUN 17)

Branch `feature/product-intel` onto `main`. **Do not merge without written
approval.** No deploy, no Fly command, no schedule, no wake in this branch.

## What a user sees after merge

One new sidebar item, **Product Intel**, between Competitor Intel and Settings
(`/product-intel`). Six tabs (Overview, Price Comparison, Brand Presence, Price
Changes, Review Queue, Stores & Scans), a Scan button that opens a store picker,
and **one matching mode** (verified data only; there is no Strict/Expanded
control). Scans do not start automatically: pressing Scan queues work and a
separate Product Intel worker processes it. If no worker is running, the page
says the scan is queued and waiting.

Nothing in the Analyzer, Competitor Intel, Settings page, existing worker,
schedules or global timeouts changes.

## Files changed outside the Product Intel paths

| File | Change |
| --- | --- |
| `frontend/src/app/components/NavLinks.jsx` | One added entry (`PackageSearch` icon, `/product-intel`, after Competitor Intel) and the icon import. Nothing else. |
| `backend/.env.example` | Documents the `PRODUCT_INTEL_*` variable names (values are local/dev defaults). |
| `backend/tests/test_migrate_reviewed.py` | The "next free migration number" assertion moves to 044. |

Everything else is under `backend/product_intel/`, `frontend/src/app/product-intel/`,
`frontend/src/lib/productIntel/`, `frontend/src/app/api/product-intel/`,
`frontend/e2e/*product-intel*`, `frontend/tests/productIntel*`,
`backend/tests/test_product_intel_*` and `docs/product-intel/`.

## Migrations and rollback order

All are additive, Product-Intel-only, and idempotent.

| # | Object |
| --- | --- |
| 032 | `product_intel_stores` (+17 seeded stores) |
| 033 | scans, store scans, scan jobs, `claim_next_product_intel_job`, domain-lock index |
| 034 | own products, own variants, offers, thumbnails |
| 035 | events |
| 036 | matches, review decisions, brand aliases, exclusion rules, brand listings |
| 037 | spend ledger |
| 038 | `product_intel_matches (store_id, id)` index |
| 039 | `product_intel_read_urls` |
| 040 | `product_intel_snapshots` |
| 041 | version indexes |
| 042 | `product_intel_data_epoch` |
| 043 | `product_intel_price_snapshots` |

Rollback must run in reverse: **043 → 042 → 041 → 040 → 039 → 038 → 037 → 036
→ 035 → 034 → 033 → 032**, using each `_down.sql` manually. Nothing depends on
a rollback for normal operation; stopping the Product Intel worker is enough to
freeze the feature, and the tables can stay.

## Settings keys used

Only two, and neither existed before this work:

- `__system_product_intel_worker_heartbeat` — the separate worker's heartbeat;
  created and removed by that worker, never by the app.
- `product_intel_apify_cap_usd` — optional paid-fallback cap, default US$0. Not
  present unless set.

The existing `__system_worker_heartbeat`, `__system_deploy_paused` and
`__system_wake_attempt:*` keys are read-only for Product Intel.

## Operational notes

- The worker entry point is `python -m product_intel.worker`; it claims only
  `product_intel_scan_jobs` and never `scraper_runs`.
- Product Intel wake stays disabled; a scan waits in the queue until the worker
  runs. The runbook is in `docs/product-intel/WORKER_ISOLATION.md` §8a.
- Peak worker memory measured 150.5 MB RSS (watsans tracked, 246 pages, 472 s),
  average CPU 25.6%; a 512 MB Machine stays near 29% at peak.
- Build impact: Product Intel adds **92 server/static files, 0.25 MB**, plus
  13 route bundles (~13 KB). No new npm dependency.
