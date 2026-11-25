# Product Intel — CHECKPOINT 2 report (Phases B-E)

Branch: `feature/product-intel`
Base `origin/main`: `a0bbcad`
Status: Phase B-E code written. Migrations 032-037 are **not applied**; no dev
database was provided. No production database, Fly, Vercel or hosting change was
made. Phase F/G are not started.

## 1. What was delivered

### Phase B — data layer (written, not applied)

Migrations `backend/db/migration_032_product_intel_stores.sql` through
`037_product_intel_spend.sql`, each with a `_down.sql`:

| Migration | Tables / object |
| --- | --- |
| 032 | `product_intel_stores`, seeded with the 16 approved competitor domains plus `cosmetics.lk` |
| 033 | `product_intel_scans`, `product_intel_store_scans`, `product_intel_scan_jobs`, `claim_next_product_intel_job`, domain-lock index |
| 034 | `product_intel_own_products`, `product_intel_own_variants`, `product_intel_offers`, `product_intel_thumbnails` |
| 035 | `product_intel_events` |
| 036 | `product_intel_matches`, `product_intel_review_decisions`, `product_intel_brand_aliases`, `product_intel_exclusion_rules`, `product_intel_brand_listings` |
| 037 | `product_intel_spend_ledger` |

Purely additive: no ALTER/DROP/constraint change on any existing table, and no
reference to `scraper_runs` or a `run_type` enum. The migration scanner reports
`[]` for destructive and non-idempotent reasons on all six. Every table has RLS
enabled, PUBLIC/anon/authenticated revoked and `service_role` granted.

Data layer: `backend/product_intel/repository.py` with store, scan, job,
catalogue, event, match, review, brand, listing and spend access. Tests use an
in-memory fake; no database connection.

### Phase C — extraction

- `polite_http.py`: robots.txt, 1 request/second/host, descriptive UA, hard stop
  on 401/403/429/CAPTCHA, byte caps, explicit Blocked/Failed results. No proxy.
- `extract/shopify.py`: pagination until short/empty, own `country=LK` read,
  `.js` reader and own barcode backfill.
- `extract/woocommerce.py`: Store API with `X-WP-Total` completeness and
  per-variation reads for variable products.
- `extract/custom/*`: full sitemap passes for beautyharbour, hibeauty and
  watsans; per-store product-URL filters; watsans brand-scope allowlist.
- `normalise.py`: brand aliases, GTIN check digit, sizes/unit price, edition,
  bundle/condition flags, exclusions.
- `scans.py`: exact Complete/Partial/Blocked/Failed/Not checked and scope rules.
- `docs/product-intel/SITEMAP_FILTER_REPORT.md` with the v4 counts per store
  (beautyharbour 1,307 sitemap URLs -> 386 unique product URLs; hibeauty 47 -> 34;
  watsans 3,066 -> 2,786).

### Phase D — matching

- `matching.py`: GTIN priority, manufacturer code, brand/name/size/variant,
  hard rules, Strict/Expanded acceptance, evidence and hashes.
- `kpi.py`: four-record-status partition and all section-6 KPI identities,
  available-comparable rules, stale badge, store bars.
- `review.py` and `matching_service.py`: persisted decisions, audit trail,
  reviewer id only, re-review only on material evidence change.
- Tests prove: different valid barcodes never match, different sizes/variants
  never exact, the six Keune Tinta variants stay separate, edition
  Same/Not stated/Unverified/Mismatch, the four statuses sum to all records, and
  the price-position rows sum to A.

### Phase E — separate worker and orchestration

- `queue.py`: one parent scan, one store result per store, one queue job per
  store, domain lock through the new queue's partial unique index, stop handling,
  tracked-URL selection.
- `worker.py`: separate `python -m product_intel.worker`; own claim RPC; own
  heartbeat key; per-run soft/hard deadlines; stale recovery; result/event/
  match persistence; no import of `worker.runner`.
- `apify_fallback.py`: ledger-only, US$0 default, no paid call.
- `thumbnails.py`: local-only thumbnails; S3 backend refused until a DEV bucket
  is approved.
- `docs/product-intel/WORKER_ISOLATION.md` contains the option (a) design.

## 2. Worker isolation answer (required)

The existing `claim_next_scraper_run` selects the oldest `queued` row from
`public.scraper_runs` with no run-type filter, so it **would** claim a Product
Intel row inserted there. Prevention: Product Intel never writes `scraper_runs`.
It uses `product_intel_scan_jobs` and `claim_next_product_intel_job` only. The
existing claim, reaper, idle-exit and global deadlines are untouched; the
separate process is `python -m product_intel.worker`.

A later Fly deployment would use a separate process group/Machine; the proposal
is in `WORKER_ISOLATION.md` and was not applied. The existing `fly.worker.toml`
is unchanged.

## 3. Heartbeat verification

- Existing worker/heartbeat key: `__system_worker_heartbeat`.
- Product Intel key: `__system_product_intel_worker_heartbeat`.
- The sidebar health badge still reads only the existing key
  (`frontend/src/lib/healthService.js:73, 107`), so it remains accurate for the
  existing worker during a long Product Intel job.
- Tests prove a Product Intel beat never creates/removes the existing row:
  `test_heartbeat_uses_its_own_key_and_never_touches_the_existing_badge` and
  `test_existing_worker_deadlines_and_heartbeat_key_are_unchanged`.
- A real 90-minute clock run needs the dev database; the deadline separation is
  covered by simulated job-control tests.

## 4. Test counts before/after each phase

Commands: `cd backend && python -m pytest -q`; `cd frontend && npm run lint`,
`npm test`, `npm run e2e`. Backend counts are `passed / skipped`.

| Point | Backend | Frontend unit | Lint | Playwright |
| --- | --- | --- | --- | --- |
| Baseline before B | 1709 / 6 | 968 | 0 errors, 115 warnings | 356 |
| After B | 1739 / 6 | 968 | 0 errors, 115 warnings | 356 |
| After C | 1781 / 6 | 968 | 0 errors, 115 warnings | 356 |
| After D | 1807 / 6 | 968 | 0 errors, 115 warnings | 356 |
| After E | 1828 / 6 | 968 | 0 errors, 115 warnings | 356 |

No existing test count dropped. New backend tests are the delta.

One environmental incident: the first post-B Playwright run had six auth
failures because a fake Supabase provider from the baseline run was still
listening on port 54321 with its one-shot tokens consumed. Killing that process
and rerunning produced 356/356. The failure was not caused by Product Intel code;
no frontend file changed in B-E.

## 5. Deviations / decisions to confirm

1. **Strong name matches in Strict.** The spec says Strict is barcode/confirmed
   only and Expanded adds Strong names, but the Review Queue reason list does not
   name "Strong name". To make manual confirmation possible, a Strong name match
   is persisted as `pending` with reason `strong_name`; Strict counts it as
   Could not verify (candidate), Expanded accepts it. This is the one place the
   implementation adds a queue reason beyond the printed list.
2. **Edition Unverified.** It is persisted as pending
   (`edition_unverified`) and is not accepted in Expanded either, because the
   spec says it never enters a KPI silently. A reviewer can confirm the match;
   the offer remains unavailable for KPIs until the edition is known.
3. **Tracked custom refresh** uses matches accepted in Expanded (Strong names
   included) to build tracked URLs. If only Strict-accepted matches should be
   refreshed, change `queue.tracked_urls_for_store`.
4. **Thumbnails** are implemented local-only and are not yet called by the
   worker. They will be wired in Phase F/G with a dev bucket or local folder;
   no S3 path is enabled.
5. **Product Intel queue** is a new table, not `scraper_runs`, because of the TOP
   RULE and the single-loop risk. This is a deliberate change from the Phase A
   audit recommendation.

## 6. Database / safety

- Migrations 032-037 were **not applied**. No DDL or data write touched the
  production Supabase project.
- No scheduled job, deploy, hosting config change, or video-analyzer change.
- `NavLinks.jsx` was not edited in B-E (Phase F).
- Raw v4 CSVs/JSONL/ZIP remain untracked; only the report and small fixtures are
  committed.

## 7. Branch hygiene note

The branch contains one commit that was not created by this Phase B-E work:
`e0d78a7 updateX02`. It touches only `.commandcode/taste/taste/taste.md` (four
lines) and no application code. It appeared on the branch during this run; it is
not part of the Product Intel implementation. If it should be dropped, say so
and it can be reverted in a follow-up commit (history was not rewritten).

## 8. Next gate

Phase F (API and six-tab UI) requires written approval of this checkpoint and
confirmation of the disposable dev database for migration application and the
Phase G first run.
