# Product Intel — CHECKPOINT 4 report (canary)

Branch: `feature/product-intel`, HEAD `da5fb5d` plus uncommitted Phase G fixes.
Run: 25 November 2026, local Windows machine, production Supabase, `service_role`
from `backend/.env` only. No Fly command, deploy, wake, schedule or merge.

## 1. Pre-run checks

| Check | Result |
| --- | --- |
| Existing worker not running locally | Pass: no `python` process, only the editor's Playwright MCP node processes |
| `product_intel_scan_jobs` empty | Pass: 0 rows before the first enqueue |
| Local env cannot start the existing worker by accident | Pass: entry point used is only `python -m product_intel.worker`; `WORKER_ENTRYPOINT=worker.runner` exists in `backend/.env` but nothing invokes it |
| No FLY_* or wake variables locally | Pass: no `FLY_*` key in `backend/.env`, `frontend/.env.local` or the process env. `frontend/.env.local` has `ON_DEMAND_WAKE=local` and `NEXT_PUBLIC_ON_DEMAND_WORKER=on` for the Analyzer/Competitor page; Product Intel never reads them and its API returns `wake.enabled=false` |
| Polite HTTP settings | Pass: robots.txt obey, 1 request/second/host, descriptive UA, stop on 401/403/429/CAPTCHA, no proxy; `tests/test_product_intel_polite_http.py` 8/8 |
| `reports_prediction_status_check` allows `UNAVAILABLE` | Pass (read-only): `CHECK (prediction_status = ANY (ARRAY['UNLOCKED','LOCKED_MUST_FIX','UNAVAILABLE']))` |

Row counts before the run were captured for every table (see section 6).

## 2. cosmetics.lk canary

### 2.1 First attempt: transient TLS failure (reported, not hidden)

The first run fetched all five pages and then aborted while writing own products:
`httpx.ReadError: [SSL: SSLV3_ALERT_BAD_RECORD_MAC]` from the Supabase host.
The worker marked the store and parent `failed` and kept the 517 rows already
written. This was a transient network error, not a store block.

Fix (Product Intel only): `_persist_result_with_retry` retries a transient write
up to 3 times, and a final failure now records pages/records/duration instead of
zeros. Tests: `test_process_job_retries_a_transient_result_write` etc.

### 2.2 Successful scans

| Run | Status | Pages attempted/read | Variants | Requests | Duration | Price parse |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Scan 1 (retry after TLS fix) | Complete | 5 / 5 | 1,244 | 6 | 399 s | 99.92% |
| Scan 2 (second run, unchanged data) | Complete | 5 / 5 | 1,244 | 6 | 615 s | 99.92% |

- 1,239 products and 1,244 variants, exactly the expected counts.
- 5 feed pages, all `country=LK`, no block, no 403/429/CAPTCHA.
- No duplicates: 0 duplicate `(own_product, external_variant)` keys.
- Stock: 969 in stock, 275 out of stock, 0 unknown (the `country=LK` read works).
- Size parsed on 1,164 of 1,244 (93.6%); 80 items have no parseable size.
- 71 variants name a country edition.
- Catalogue completely unchanged between the two scans.

### 2.3 Own-barcode fill rate

The canary read the feed only; it does not run the one-off `.js` barcode
backfill. Result: **0 of 1,244 variants have a barcode yet**, and 0 valid GTINs.
This is expected and is the reason Strict coverage is 0: barcode evidence needs
the backfill. A previous feed-only scan had already written the catalogue, and
the new preservation rule (below) keeps any barcode the backfill later adds.

Fix made during the canary: a feed scan used to overwrite an existing own
barcode with `NULL`. Now a missing feed barcode keeps the stored one. Test:
`test_own_scan_preserves_a_previously_backfilled_barcode`.

### 2.4 Second-scan event check

Second scan on unchanged data: **0 events** of any type, as required. No price,
stock, discount, new-product or removal false positives.

## 3. kikibeauty.lk canary

| Metric | Value |
| --- | --- |
| Status | Complete |
| Pages attempted/read | 4 / 4 |
| `X-WP-Total` vs read | 365 = 365 |
| Records | 365 offers |
| Requests | 5 |
| Duration | 197-247 s across runs |
| Price parse | 100% |
| Stock | 268 in stock, 97 out of stock, 0 unknown |
| SKU / GTIN | none published: 0 of 365 have a SKU or GTIN (Store API) |
| Size parsed | 212 of 365 (58.1%) |
| Block | none |

## 4. Bugs found and fixed during the canary (all inside Product Intel)

1. **Transient TLS write aborted the whole store.** Fixed with bounded retry
   and failure fields that keep counters.
2. **`match_score` was not a column** on `product_intel_matches`, so the first
   kikibeauty run wrote its 365 offers and then failed at match persistence.
   Fixed by removing the extra field; the score stays in
   `evidence.name.score`. The rerun wrote 855 matches.
3. **Feed scan erased a stored barcode.** Fixed by preserving the existing
   barcode/GTIN when the feed omits it.
4. **Stop did not stop a job that was writing results.** A 365-row write took
   about 4 minutes; Stop was ignored until completion. Persistence now checks the
   stop flag between rows and marks the store Partial, keeping observed rows.
   Verified live: job `partial`, parent `stopped`, 365 records kept.
5. **Literal HTML entities in titles** (`&#038;`, `&#8217;`, `&#8211;`).
   Fixed with one `clean_text` decode in normalisation and all three extractors.
   Recheck: 0 offer titles contain entities (was 23).
6. **Strong match across product forms** (a Cleanser matched a Lotion as Strong).
   Fixed with form-group conflict handling; a conflicting form can now only be
   Medium/Weak and never Expanded-accepted, and the evidence hash includes the
   flag so old rows reclassify. Recheck: the pair is gone; all remaining Strong
   pairs share a product form.
7. **KPI read in my own diagnostic script hit PostgREST's 1,000-row cap.** This
   was a test script, not shipped code; the UI/server path paginates. Numbers in
   this report come from the paginated loaders.

## 5. Domain lock and Stop

| Test | Result |
| --- | --- |
| Second enqueue for the same store while one is active | Blocked: second parent `partial`, store `not_checked` "Scan already running for this store", 0 jobs created |
| Stop a queued scan | Parent `stopped`, store `partial` "Stopped before the worker claimed this store", job `stopped`, cancel flag set |
| Stop a running scan | Job `partial`, store `partial`, 365 rows kept, parent `stopped` |

## 6. KPI and matching (strict and expanded)

With only cosmetics.lk (own, no barcodes yet) and kikibeauty.lk (competitor)
loaded, across all 1,244 own variants:

| Metric | Strict | Expanded |
| --- | ---: | ---: |
| All records | 1,244 | 1,244 |
| Excluded | 39 | 39 |
| Eligible | 1,205 | 1,205 |
| Matched | 0 | 35 |
| Matched with an available comparable offer | 0 | 32 |
| Matched, none available | 0 | 3 |
| No comparable offer | 0 | 0 |
| Could not verify | 1,205 | 1,170 |
| Matching coverage | 0.0% | 2.9% |
| Competitor price index | — | 72.53 |
| Competitor cheaper / tie / we're cheapest | 0 / 0 / 0 | 32 / 0 / 0 |

Causes: `store_not_complete` 1,022; `candidate` 170 (strict) / 135 (expanded);
`edition_unverified` 13.

Strict is 0 because no own barcode exists yet and only one competitor store is
loaded. The identity holds in both modes:
`matched + no comparable + could not verify + excluded = 1,244`, and the three
price-position rows sum to A.

Excluded, by reason: Bundle SKU 35, Bundle-like title 3, Zero/missing price 1
(the "Beauty Consultation" non-product is caught by the title rule). 15 stores
are not yet Complete, which is the dominant Could-not-verify cause, as expected.

Review Queue: **855 pending candidates**, reasons:
`size_ambiguous` 489, `weak_name` 206, `medium_name` 100, `strong_name` 39,
`edition_unverified` 21.

- Barcode conflicts: 0 (no competitor barcode in this pair of stores).
- Edition-unverified offers: 138 cached matches; 21 pending review.
- Strong-name barcode agreement: **not computable yet**, because
  `ours`/`theirs` barcodes are absent on both sides (0 of 114 Strong pairs have
  either side). So this run cannot be compared with the earlier 72.8%; that
  needs the own backfill and barcode-publishing stores (essentials,
  libertystore, realcosmetics). I did not invent a figure.

### Surprising matches reviewed

The strongest price signal is that on 35 Strong pairs kikibeauty is cheaper than
us 33 times and dearer 2 times (mean 7,379 vs 9,971 LKR). Spot-checking shows
same-form pairs (Cleanser to Cleanser, Serum to Serum), so this is a real price
position, not a mis-match artefact - though Strong matches remain review
candidates, not Strict facts.

The earlier Cleanser-to-Lotion Strong pair and the "Baby Moisturizing Lotion
237ml to Moisturizing Lotion 236ml" pair are size/edition-adjacent; the former is
now demoted, the latter stays Strong because both are lotion-form and the size
gap is only 1 ml (a separate size review item).

## 7. UI against real data (every tab)

Rendered locally with the real payloads through a temporary Playwright spec
(deleted afterwards; not committed). All six tabs rendered:

| Tab | Result |
| --- | --- |
| Overview | Renders. Coverage 0.0% (0 of 1,205), index "—" with n=0, 1,239-row grid intact. Identity banner absent because the check passes. |
| Price Comparison | Renders 1,239 parent rows; expansion and offer rows present. |
| Brand Presence | 124 brand rows rendered. |
| Price Changes | Correct empty state: "A baseline is captured; changes appear after the second Complete scan." |
| Review Queue | 847 candidates; barcode conflicts sort first (none), strong last; empty-safe. |
| Stores & Scans | Renders; health chips, per-store rows, costs US$0.00. |

Console: no Product Intel request failed; the only 4xx/5xx were unrelated shell
endpoints (`/api/health/detail` 503 and the Competitor page mocks absent in this
temporary spec). No React page errors.

One cosmetic issue: the header copy on this branch reads "competitor webstores"
rather than "16 competitor webstores" because of a pre-existing local edit in
`ProductIntelHeader.jsx` that I did not make; I left it untouched. Say if you
want the original wording restored.

## 8. Heartbeat

- Existing key `__system_worker_heartbeat` is unchanged (worker `stopped`,
  `SYSTEM OFFLINE`, last poll from the previous Fly worker). The 90-minute test
  belongs to the longest Phase G job; the canary did not run long enough to
  exercise it.
- Product Intel heartbeat key `__system_product_intel_worker_heartbeat` is
  written with the local PID and is removed on worker exit.
- The status-badge logic in `frontend/src/lib/healthService.js` reads only the
  existing key; no Product Intel code writes it. Test
  `test_heartbeat_uses_its_own_key_and_never_touches_the_existing_badge` still
  passes.

## 9. Row counts after the canary

`EXISTING_TABLE_DIFFS` (every table except Product Intel):

```json
{"applied_migrations": [29, 35], "settings": [6, 7]}
```

- `applied_migrations` 29 -> 35 is the approved 032-037 apply at CHECKPOINT 3,
  not a canary write. `migration_031` is not recorded, as you said to expect.
- `settings` 6 -> 7 is exactly one new key, `__system_product_intel_worker_heartbeat`.
  Verified keys now: `__system_deploy_paused`, `__system_product_intel_worker_heartbeat`,
  `__system_wake_attempt:...`, `__system_worker_heartbeat`, `app_rules`,
  `facebook_urls`, `qc_ai_findings`. The existing `__system_worker_heartbeat`
  value is unchanged.
- Every other existing table (`competitors` 67, `analysis_jobs` 17,
  `scraper_runs` 514, `competitor_posts` 1901, `post_metric_snapshots` 2405,
  `reports` 20, `findings` 64, `usage_events` 122, `videos` 22) is unchanged.

Product Intel rows now:

| Table | Rows |
| --- | ---: |
| `product_intel_own_products` | 1,239 |
| `product_intel_own_variants` | 1,244 |
| `product_intel_offers` | 365 |
| `product_intel_matches` | 855 |
| `product_intel_scans` | 11 |
| `product_intel_store_scans` | 11 |
| `product_intel_scan_jobs` | 10 |
| `product_intel_stores` | 17 |
| `product_intel_events` | 0 |
| `product_intel_review_decisions` | 0 |
| `product_intel_spend_ledger` | 0 |

Nothing was deleted or truncated in any table.

## 10. Current state and next gate

- Canary scans complete; the Product Intel rows are the first real data. Nothing
  was deleted.
- 15 stores remain unscanned, plus the own `.js` barcode backfill has not run.
- Full suites: backend 1,838 passed / 6 skipped; frontend unit 998; lint 0
  errors / 115 warnings; Playwright 363 (from CHECKPOINT 3).
- Fixes are uncommitted on `feature/product-intel`; I will commit them after your
  CP4 review so the diff is easy to inspect.

**STOP at CHECKPOINT 4.** Awaiting approval before the remaining stores (full
run) and the 90-minute heartbeat test.
