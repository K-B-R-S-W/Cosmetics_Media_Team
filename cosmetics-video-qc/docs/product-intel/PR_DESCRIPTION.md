# Pull request: Product Intel (RUN 17)

Branch `feature/product-intel` onto `main`. **Do not merge without written
approval.** No deploy, no Fly command, no schedule, no wake in this branch.

## What a user sees after merge

One new sidebar item, **Product Intel**, between Competitor Intel and Settings
(`/product-intel`). Four tabs (Price Comparison, Brand Presence, Price Changes,
Review Queue), a primary Scan button that opens one Scan popup covering every
store, and **one matching mode** (verified data only; there is no Strict/Expanded
control). The Overview and Stores & Scans tabs were removed in CHECKPOINT 11: the
verification line moved into the Price Comparison header, and the store list,
per-store status and scan history moved into the Scan popup. Old `?tab=overview`
and `?tab=stores` bookmarks open Price Comparison without an error. Scans do not
start automatically: pressing Scan queues work and a separate Product Intel worker
processes it. If no worker is running, the page says the scan is queued and
waiting.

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

## Known migration-runner conditions: 031 and 014

Two pre-existing conditions affect `python -m db.migrate --apply`. Neither is
introduced or changed by this work, and **no change is proposed here**.

### Migration 031 is not recorded in the ledger

`migration_031_prediction_status_unavailable.sql` is `not recorded`, so the runner
treats it as pending. It is an `ADD CONSTRAINT` migration from another feature,
and every Product Intel migration from 032 onward is already applied. Product
Intel work has therefore held 031 out of `backend/db/` while applying its own
migrations, then restored it unchanged. Options:

| Option | What it does | What it changes |
|---|---|---|
| Leave as is | Keep holding 031 out by hand for each future Product Intel migration | Nothing in the repo; the manual step stays and must be documented in every runbook |
| Apply 031 for real | Run it against the database once, after reviewing what constraint it adds and whether it is already satisfied | Its constraint becomes live; the ledger records it; no Product Intel change |
| Record 031 without running it | Insert its row into `applied_migrations` with its real checksum | The ledger claims it applied when it may not have; only safe after verifying the constraint exists |
| Teach the runner to skip a named file | Add a documented skip list in `migrate.py` | Changes the shared migration runner (outside Product Intel), and a permanently skipped migration is a silent gap |

Recommendation: apply 031 for real if its constraint is still wanted, otherwise
delete it and its down file in a dedicated change. Doing either inside this PR
would widen its scope beyond Product Intel, so it is left to a separate decision.

### Migration 014 has a checksum mismatch

`migration_014_presenter_idempotency.sql` is `applied` with a checksum mismatch,
which means the applied file's bytes differ from the committed file. The runner
refuses to re-run it, which is correct. It is unrelated to Product Intel.
Options:

| Option | What it does | Risk |
|---|---|---|
| Leave as is | No further action; the ledger keeps both checksums for audit | None today; the mismatch stays visible in `--status` |
| Re-pin the checksum | Update the ledger to the current file | Rewrites audit history; only correct if the applied SQL really is the current file |
| Restore the applied bytes | Recover the file as it was when applied | Needs the original bytes; otherwise impossible to verify |

Recommendation: leave as is and note it, because it predates this work and no
Product Intel migration depends on 014.

