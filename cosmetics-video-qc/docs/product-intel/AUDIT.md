# Product Intel — Phase A read-only audit

Branch: `feature/product-intel`
Base: `origin/main` = `a0bbcad` (merge of PR #105; includes `b08c4b1`, Run 1)
Audit date: 25 November 2026
Scope: read-only. No application code, database write, network spend or deploy was performed for this report. The only file this phase adds is `docs/product-intel/AUDIT.md` (and the approved spec is kept alongside it).

References are relative to the repository root that git calls the top level: `Media Team/`. The application lives under `cosmetics-video-qc/`.

---

## 1. Executive summary

The existing app is reusable for Product Intel at the platform level, but the feature cannot be implemented by extending the `competitors` table or the existing social scrape run type without a small number of deliberate additions.

What already fits:

- The on-demand worker wake path (Vercel route inserts a queue row, then wakes the stopped Fly Machine) is working and generic.
- `scraper_runs` already has a queue, a scope key with a partial unique index on active work (migration 028), an atomic claim RPC, a stale-run reaper and a single-worker poll loop.
- Private object storage already exists (one S3-compatible bucket, presigned GET), so product thumbnails need no new bucket.
- Authentication is global middleware: any new `/api/product-intel/*` route is protected automatically and returns JSON 401 for an unauthenticated API call.
- The frontend has the exact state, dialog, table, pagination and error patterns the spec asks to reuse.

What must be added or decided before Phase B:

1. **A Product Intel store registry is required.** `competitors` is a social-account table (one row per platform handle), not a webstore table. `website_domain` exists but is duplicated across a brand's social rows, there is no Cosmetics.lk website row in the seed, and `is_own` currently marks public social pages, not the storefront. Product Intel needs its own 17-store registry (16 competitors + cosmetics.lk).
2. **The worker hard timeout is shorter than a full watsans.lk scan.** `WORKER_SCRAPER_HARD_TIMEOUT_SEC` defaults to 3600 s (`backend/worker/runtime_config.py:35-40`), while the approved spec and v4 evidence put a full watsans pass at about 81 minutes (4860 s). The hard deadline kills the process (`backend/worker/hard_deadline.py:31-51`). A product-intel-specific per-run deadline, or page chunking, is required. Idle exit itself does not kill a running job, but a machine stop/deploy can after the 60 s Fly kill window.
3. **Domain-level locking should reuse migration 028, not invent a second lock.** One queue row per selected store with `scope_key = product_intel_scan:all:<domain>` gives exactly one active row per domain through `uq_scraper_runs_active_scope`. A parent scan row plus per-store result rows give the UI its scan identity.
4. **The v4 custom parsers are samples, not full scans.** `CUSTOM_PAGES = 12` and `CUSTOM_FULL_IF_AT_MOST = 40` (`product_intel_colab_v4.ipynb`, code cell 2, source lines 22-23, 1215-1260). beautyharbour.lk (771 products) and watsans.lk (2,786 products) were not read completely. The spec's Complete definition requires every sitemap product URL to be attempted. Phase C must write real full parsers, not copy the sampler.
5. **The v4 `country=LK` test read only page 1.** `own_stock_audit` calls `products.json?limit=250&country=LK` once (v4 source lines 1812-1817); the spec's first-run acceptance requires pagination until a short/empty page (five pages at test time). The paged implementation is new work.
6. **Reviewer identity must not follow the existing stop-scan precedent.** `stopScan.buildCancelDetails` stores `user.email || user.id` (`frontend/src/lib/stopScan.js:26-33`). The spec forbids rendering or storing reviewer email/name in the audit trail; Product Intel must store only `user.id` from `getCurrentUser()` (`frontend/src/lib/supabaseAuthServer.js:31-40`).
7. **The existing `CompetitorPicker` is not a webstore picker.** It is built around social competitor names/handles. The spec asks to reuse the "CompetitorPicker (store selection)" pattern; code reality needs either an explicit `options` mode or a sibling store picker that reuses its chips/dialog behaviour. This should be an explicit checkpoint decision.
8. **The KPI partition has no existing engine.** Product Intel must compute record status and the price-position identities from the new current-state tables and prove them in tests; no current report or competitor KPI code can be reused for these formulas.

None of these require changing the video analyzer.

---

## 2. Apify client

File: `backend/competitors/apify_client.py`

### 2.1 Token resolver and failover

- `_get_tokens(workload)` (`apify_client.py:91-143`) derives the environment slot names from the workload name:
  - `APIFY_API_TOKEN_<WORKLOAD>_1`
  - `APIFY_API_TOKEN_<WORKLOAD>_2`
  - `APIFY_API_TOKEN_<WORKLOAD>`
  - plus workload-specific aliases for `facebook`, `reserve` and `profile_reserve`.
- Resolution goes through `resolve_provider_values` (`apify_client.py:117`), so a new workload name works without changing the resolver. A Product Intel workload would resolve `APIFY_API_TOKEN_PRODUCT_INTEL_1/2` (or the un-suffixed name) if those values are configured.
- `_call_actor_with_failover` (`apify_client.py:285-391`) tries Slot 1, then Slot 2 only when the error is a failover error: HTTP 401/402/403/429 or message text containing rate limit/compute units/usage limit/quota/unauthorized/forbidden (`apify_client.py:375-387`). Any other error is raised immediately; it is not silently retried on the second account.
- No token is logged by the failover path; the printed line names the workload and slot only (`apify_client.py:311`).

### 2.2 Timeouts and stalls

- `APIFY_HTTP_TIMEOUT_SEC` default 60 s, `APIFY_MAX_RETRIES` default 3, `APIFY_WAIT_TIMEOUT_SEC` default 60 s, `APIFY_RUN_DEADLINE_SEC` default 600 s (`apify_client.py:150-153`).
- `_get_client_for_token` applies short/medium/long/max HTTP timeouts (`apify_client.py:197-225`).
- `_run_with_deadline` runs the actor call and the dataset fetch on a worker thread and raises `ApifyStallError` at the hard deadline (`apify_client.py:172-191, 313-368`). This prevents one stalled response from blocking a scan forever.
- `ApifyStallError` carries only actor, phase and seconds — no token or URL (`apify_client.py:156-169`).

### 2.3 Cost tracking

- Cost is written only when the caller passes a `run_meta` dict (`apify_client.py:327-361`). It first reads `usage_total_usd`/`usageTotalUsd` from the actor-call result, then reads the run detail and prefers the larger of the compute total and the pay-per-event total (`apify_client.py:338-357`; `_charged_event_cost` at `263-282`).
- This is per-call reporting, not a spend cap. There is no global Apify budget in `apify_client.py`. Caps currently live in callers, for example `ProfileCostBudget` used by competitor checks (`backend/competitors/check_run.py:27, 861-872` in the worker path).
- A Product Intel fallback must therefore add its own spend ledger and refuse a paid call before it starts. US$0 default means no paid call at all.

### 2.4 Does a new `product_intel` workload work without code changes?

Yes for token resolution, failover and per-run cost capture: call `_call_actor_with_failover("product_intel", actor_id, run_input, run_meta)`. No `APIFY_ACTORS` entry is required because the function takes the actor id explicitly. No resolver table change is required.

No for the spending policy: the caller must implement the cap/ledger. Also, Apify is fallback only in v1; with the default cap US$0 it must refuse before the first paid call and record a refusal, not start and then discover the cap.

---

## 3. Competitor registry

### 3.1 Table shape

`public.competitors` is created in `backend/db/supabase_schema.sql:273-287`:

- `id`, `name`, `platform`, `handle`, `is_active`, `last_scraped_at`, `created_at`
- `website_domain TEXT` (`supabase_schema.sql:282`)
- `alternate_domains JSONB NOT NULL DEFAULT '[]'` (`supabase_schema.sql:283`)
- `search_keywords JSONB NOT NULL DEFAULT '[]'` (`supabase_schema.sql:285`)
- unique `(platform, handle)` (`supabase_schema.sql:286`)

`is_own` is not in that base CREATE because it was added later by migration 021 (`backend/db/migration_021_post_metric_snapshots.sql:84`). It marks Cosmetics.lk's public social pages so the dashboard can separate "ours" from competitors; it is not a webstore flag.

### 3.2 Domain helpers

`backend/competitors/domains.py`:

- `normalize_domain` (`domains.py:44-74`) returns the bare lowercase host, rejects social/link-shortener hosts (`REJECTED_HOSTS` at `19-37`), bare handles, IPs and empty values.
- `normalize_domains` caps alternates at `MAX_ALTERNATE_DOMAINS = 3` (`domains.py:16, 77-94`).
- `competitor_domains` orders primary then alternates (`domains.py:97-107`).
- `host_of` and `matched_domain` support landing-page host matching (`domains.py:110-130`).

This code is useful for normalising the 17 domains, but it is not a store registry.

### 3.3 Rows per brand and whether cosmetics.lk exists

- The social seed (`backend/db/seed.py:3-22`) holds 18 brand names and creates zero, one or two rows per brand depending on whether an Instagram/TikTok handle exists (`seed.py:30-41`). It includes two brands not in the Product Intel list (`simplyglow`, `Dreams of Ceylonese`) and does **not** create a Cosmetics.lk website row.
- The website seed (`backend/db/seed_website_domains.py:20-39`) contains exactly the 16 competitor domains from the spec, including alternates for Spa Ceylon and watsans. It writes `website_domain` onto the existing brand rows; it does not insert a row and does not include `cosmetics.lk`.
- The published Settings flow treats `is_own` rows as a separate "Our brands" block (`frontend/src/app/api/settings/competitors/route.js:86-91, 112-115`) and the POST path keeps the two scopes apart (`route.js:129-140`). Cosmetics.lk may exist in production because someone added it through Settings, but no repository seed guarantees it and no code makes its `website_domain` authoritative for a storefront read.

Conclusion: Product Intel needs `product_intel_stores` and a seed of 17 rows. The existing `website_domain` values are a good source for that seed (and should be checked against the live Settings data), but the new table must not depend on the number or platform mix of `competitors` rows.

### 3.4 Brand-source reliability

The v4 results already identify the stores whose `vendor` is just the store name: angelsbeauty.lk, janet.lk, luxessebeauty.lk, naturalcosmeticslk.com (`docs/product-intel/product_intel_v4_results.json`, `summary[].notes`). The store registry therefore needs a `brand_source` value per store (`vendor`, `brand_taxonomy`, `title_derived`, `category_derived`, `unknown`) because Brand Presence cannot treat a title-derived brand as a "Not Detected" verdict with the same confidence as a vendor or taxonomy brand.

---

## 4. Scan identity, locking and queueing

### 4.1 Scope key and the active-work index

`backend/competitors/run_scope.py`:

- `scope_key(run_type, platform="all", target="all", days=None)` builds `<run_type>:<platform>:<target>[:<days>]` (`run_scope.py:58-77`).
- `canonical_run_type` folds legacy `competitor` onto `competitor_posts` (`run_scope.py:30-39`).
- `scope_key_hash` is available for fixed-width indexes (`run_scope.py:90-92`), but migration 028 indexes the text key directly.

`backend/db/migration_028_scraper_run_scope_key.sql`:

- Adds nullable `scope_key` (`028:16-18`).
- Backfills existing rows from run_type/platform or `details->>'scope_key'` (`028:20-27`).
- Creates `uq_scraper_runs_active_scope` on `scope_key` only for `status IN ('queued','running')`, but only when no duplicate active keys already exist (`028:29-74`). If duplicates exist it raises a notice and skips the index; this is the documented safe behaviour.
- Adds `scraper_runs_scope_active_idx` for the lookup (`028:77-78`).

This index is the existing domain-level lock mechanism. It applies to every `scraper_runs` row, so a Product Intel queue row using a domain-specific scope key is protected by the same guarantee. A second enqueue receives Postgres `23505`; the existing frontend already translates that to a 409 "already queued or running" (`frontend/src/app/api/competitors/route.js:427-435`; `backend/competitors/schedule_tick.py:251-260`).

### 4.2 Schedule code (social only; not to be reused for Product Intel)

- `backend/competitors/scheduler.py` is a standalone weekly social-post scheduler with an optional immediate run (`scheduler.py:28-73`). It is not the worker queue and must not be used for Product Intel.
- `backend/competitors/schedule_tick.py` reads the `competitor_schedule` settings row, evaluates the Sri Lanka weekday, refuses missing/malformed settings, checks active work with a scope-aware guard (`schedule_tick.py:199-229`), inserts one `scraper_runs` row with `source = schedule_tick` and the scope key (`schedule_tick.py:232-263`), and stamps the last-enqueue times (`schedule_tick.py:308-333`).
- The existing cron is the single Vercel entry `frontend/vercel.json` -> `/api/cron/competitor-scan`. Product Intel must add no schedule and no cron; the spec says scans start only when a person triggers them.

### 4.3 How the on-demand worker is woken

1. A route inserts the queue row first. The competitor scan route shows the pattern: build the scope key, insert `scraper_runs` with `status = 'queued'`, translate duplicate key to 409 (`frontend/src/app/api/competitors/route.js:413-437`).
2. The route calls `launchBackend` for local development (`backendLauncher.js:30-42`). On Vercel this returns `launched: false` and does not spawn anything.
3. After the response, the route calls `wakeWorkerSafely` (`frontend/src/app/api/competitors/route.js:439-456`; `frontend/src/lib/wakeWorker.js:247-272`).
4. The wake provider is `ON_DEMAND_WAKE = off | local | fly` (`frontend/src/lib/onDemandWorker.js:14-19`). `fly` POSTs `https://api.machines.dev/v1/apps/{FLY_APP_NAME}/machines/{FLY_WORKER_MACHINE_ID}/start` with a server-only `FLY_API_TOKEN` (`wakeWorker.js:138-245`). It has a 3 s timeout and one retry; an already-started response counts as success.
5. Before a stale-queue wake, the status route reads the `__system_worker_heartbeat` settings row; a fresh heartbeat (120 s) skips the API call (`frontend/src/lib/workerHeartbeat.js:1-28`; `staleQueueWake.js:57-66`).
6. Stale queued rows older than 30 s are re-woken with a per-row attempt limit and spacing, and wake failures are recorded on the queue row's `wake_error` column (`frontend/src/lib/staleQueueWake.js:8-101`; `backend/db/migration_027_queue_wake_error.sql:13-17`).

### 4.4 How the worker claims work

- The worker is `python -m worker.runner` (`fly.worker.toml:28-29`).
- `WorkerService._process_pending_scrapers` calls the atomic RPC `claim_next_scraper_run(p_worker_id)` (`backend/worker/runner.py:826-838`). The RPC selects the oldest `queued` row with `FOR UPDATE SKIP LOCKED`, sets `status='running'`, `worker_id`, and `started_at=NOW()` (`backend/db/migration_015_atomic_deploy_claim_gate.sql:44-81`). The RPC also refuses to claim while the deploy-pause settings row is on (`015:53-59`).
- The claim is one scraper run at a time; the run is processed **inline** in the same loop iteration under `HardDeadline(scraper_timeout)` (`runner.py:840-887`). There is no thread pool for scraper runs.
- An analysis job claim is separate and uses `claim_next_processing_job` (`backend/worker/job_claim.py:109-142`; migration 015:3-42).
- One worker can therefore process one product-intel store job at a time; two worker machines could process two store jobs in parallel because of `SKIP LOCKED`, and the domain lock still prevents two jobs for the same domain.

### 4.5 How the worker exits when idle, and whether it can kill a running scan

- `WORKER_IDLE_EXIT_SEC` is parsed at startup; unset/blank/garbage disables idle exit (`backend/worker/runner.py:120-132`). `fly.worker.toml:39` sets it to 60 s.
- `IdleExitPolicy.observe` only reports expiry when there is no active job and the queue is empty; a non-empty queue or active job clears the window (`backend/worker/idle_exit.py:24-39`).
- The loop resets the idle policy after a scraper run or analysis job (`runner.py:1158-1164, 1183-1189`), checks the queues, re-checks them once more, and only then exits (`runner.py:1191-1209`).
- `_queues_have_work` counts `analysis_jobs` with status queued/waiting, `scraper_runs` with status exactly `queued`, and non-stale `brand_check` rows (`runner.py:742-782`). It does not count a `running` scraper; it does not need to, because the run is inline and the loop is not idle while it executes.
- Therefore **idle exit cannot kill a running scraper run**. It can only exit after the run returns and the queue is empty.
- What can kill a running run is an external stop/deploy: Fly sends SIGTERM at machine stop, `kill_timeout = 60s` (`fly.worker.toml:14-19`), and the worker's SIGTERM handler sets `running=false` but cannot interrupt the inline scan. After 60 s Fly kills the process. The next worker's startup recovery `_reap_stale_scrapers` marks the row `error` (`runner.py:644-671`) only after `max(2700, scraper_hard_timeout_sec + 300)` seconds. The spec's "Partial (stopped or timed out)" needs the Product Intel handler to catch a cooperative stop and write Partial before that hard kill, not rely on the reaper.
- The global hard deadline is `WORKER_SCRAPER_HARD_TIMEOUT_SEC` default 3600 s (`backend/worker/runtime_config.py:35-40`). `_reap_stale_scrapers` uses the same value plus 300 s (`runner.py:644-648`). A full watsans scan (about 4860 s) exceeds this. Changing the global value affects all social scrapes; a per-run product-intel deadline is the narrower change.

### 4.6 Where a domain-level Product Intel lock fits

Use one `scraper_runs` row per selected store:

- `run_type = 'product_intel_scan'`
- `platform = 'all'`
- `target = <domain>` and `scope_key = product_intel_scan:all:<domain>`
- `details = { scan_id, store_id, mode, scope, route, soft_deadline_sec }`

Then:

- The existing partial unique index permits at most one queued/running row per domain.
- A store already scanning is a `23505`; the API records that store as `not_checked` with reason "scan already running" and returns a clear per-store result instead of failing the whole scan.
- The parent `product_intel_scans` row is the user-visible scan identity; `product_intel_store_scans` rows carry per-store status, scope, counts and errors.
- The queue row is the lock; no second lock table is needed. The parent row must be finalized after the last store job; each job can call an idempotent finalizer.
- A manual "Scan this store" uses the same mechanism with a one-store parent scan.

### 4.7 Slow-store execution options

Option A (recommended): per-run soft deadline override.

- Add `details.soft_deadline_sec` to the Product Intel queue row. The handler stops cleanly before it, writes the store scan as Partial with observed data, and returns.
- The worker's outer `HardDeadline` must be raised for this run type only (for example `soft_deadline_sec + 300`), and `_reap_stale_scrapers` must use the same per-run value when present. This is a contained worker change, not an idle-exit change, and will be reported at CHECKPOINT 1/2.
- Defaults: 5400 s for a full watsans job, 4200 s for a watsans brand-scoped job, 3600 s for other stores, never below the configured global minimum.

Option B: page chunking with a resume cursor. More moving parts and more queue rows, but it keeps every job under the existing global timeout and never needs a worker deadline change. It also makes a stopped scan naturally Partial. It is the fallback if the per-run deadline is rejected.

Do not solve this by raising the global `WORKER_SCRAPER_HARD_TIMEOUT_SEC` without saying so: it changes the failure window for every social scrape and makes the stale-run reaper slower.

---

## 5. Storage

- The schema file explicitly says Supabase Storage buckets are not created; videos, frames, reports and exports live in one private S3-compatible bucket (`backend/db/supabase_schema.sql:16-18`).
- Migration 011 exists only to mark the legacy Supabase buckets private (`backend/db/migration_011_storage_buckets_private.sql:1-3`). The migration docs record it as a no-op because `storage.buckets` is empty (`docs/db-migrations.md:72-77`). It is not the current thumbnail mechanism.
- The live storage abstraction is `backend/storage/s3.py`:
  - one private bucket configured by `S3_*` only (`s3.py:1-20, 63-113`)
  - `upload_bytes` / `upload_file` (`s3.py:132-153`)
  - `presign_get` with a 1 h default (`s3.py:186-192`)
  - lifecycle rules only for `uploads/`, `videos/`, `frames/`, `healthcheck/` (`s3.py:38-54, 205-221`). A new `product-intel/` prefix is therefore not expired by the current lifecycle.
- The frontend signs GETs with the same bucket and credentials (`frontend/src/lib/s3Server.js:13-57, 133-147`), and the competitor page already presigns cached previews rather than hotlinking (`frontend/src/app/api/competitors/route.js:272-288`).
- Thumbnail design: store only small thumbnails for matched products (spec section 9) under a new prefix such as `product-intel/thumbnails/<store>/<hash>.webp`; persist the key, dimensions, bytes and source in `product_intel_thumbnails`; return presigned GETs in the API payload. No bucket or lifecycle change is required, but the `S3_*` env must already be configured on the worker and Vercel.

---

## 6. Frontend

### 6.1 Sidebar and route

- `frontend/src/app/components/NavLinks.jsx:21-26` is the one sidebar array. Product Intel goes between `/competitors` and `/settings` with label "Product Intel".
- `frontend/src/app/layout.jsx:39` renders `NavLinks` for every route, so a new `frontend/src/app/product-intel/page.jsx` automatically gets the shell. Do not add a second sidebar or a route outside `/product-intel`.

### 6.2 Existing page structure to reuse

- The Competitors page is one large client component (`frontend/src/app/competitors/page.jsx`, 1,848 lines) with tabs, dialogs, polling, server-side paging and URL-less local state (`page.jsx:78-160`). Product Intel must not copy this monolith; split the six tabs into components and keep shared hooks/helpers in `frontend/src/lib/productIntel/`.
- Existing components named by the spec:
  - `PageStatus` (`frontend/src/app/components/PageStatus.jsx`)
  - `StartingNote` (`frontend/src/app/components/StartingNote.jsx`)
  - `ErrorPanel` (`frontend/src/app/components/ErrorPanel.jsx`)
  - `DismissibleNotice` (`frontend/src/app/competitors/DismissibleNotice.jsx`)
  - `CheckProgressDialog` (`frontend/src/app/competitors/CheckProgressDialog.jsx`)
  - `StopScanDialog` (`frontend/src/app/competitors/StopScanDialog.jsx`)
  - `ScanResultBanner` (`frontend/src/app/competitors/ScanResultBanner.jsx`)
- The existing `CompetitorPicker` (`frontend/src/app/competitors/CompetitorPicker.jsx`) is social-account oriented. It can supply the chip/dialog interaction, but the Product Intel scan popup needs a table of extraction method, last duration, maximum records and cost per store, plus the watsans scope option. A new `ProductStorePicker`/`ScanDialog` built from the same primitives is the lower-risk design; if the spec's "reuse CompetitorPicker" is strict, it needs a generic `options` mode first.
- The existing stop flow stores the cancelling user as email or id (`frontend/src/lib/stopScan.js:26-33`) and the route updates `details` on the active row (`frontend/src/app/api/competitors/stop/route.js:49-63`). Product Intel needs its own stop helper that stores `stop_requested_by = user.id` only, plus a per-store queued/running cancel flag.

### 6.3 API route conventions

- All routes live under `frontend/src/app/api/**/route.js` and export `GET`/`POST` handlers. The competitor scan route shows the shape: `NextResponse`, `getServerSupabase()`, `internalError`, `export const dynamic = "force-dynamic"`, `revalidate = 0`, and optional `maxDuration` (`frontend/src/app/api/competitors/route.js:1-35, 133-467`).
- `getServerSupabase()` uses the service-role key (`frontend/src/lib/supabaseServer.js:5-27`). RLS is therefore not the gate for route reads; the middleware session is.
- `internalError` logs the real error with a request id and returns only a generic 500 body (`frontend/src/lib/apiError.js:9-16`).
- The middleware protects every non-public path, including all `/api/*`; an unauthenticated API request gets JSON 401, not a redirect (`frontend/src/lib/supabaseAuthMiddleware.js:91-117`). New `/api/product-intel/*` routes need no extra auth code, but mutating actions should still call `getCurrentUser()` to record the user id (`frontend/src/lib/supabaseAuthServer.js:31-40`).
- The existing route already uses a server-side pagination/order helper and chunked selects for the 1,000-row PostgREST cap (`competitors/route.js:66-99`). Product Intel's 17k offers need the same discipline, or one SQL RPC/view, not a single unbounded select.

### 6.4 Playwright

- Config: `frontend/playwright.config.mjs:44-98`. It starts a fake Supabase identity provider, uses a `setup` project that writes `.auth/state.json`, runs Chromium only, workers=1, and ignores `e2e/audit/**`.
- New specs belong in `frontend/e2e/product-intel*.spec.mjs`; they should use `e2e/support/` and must never read live storage (`playwright.config.mjs:17-22`).
- Unit tests live in `frontend/tests/*.test.mjs` and run under `node --test` (`frontend/package.json`). Add contracts/KPI/filter tests there before the Playwright flows.
- The main flows the spec names (first scan, price check, brand investigation, review, failed store) need one spec each, plus URL-state/refresh, empty/error states and the responsive card view.

---

## 7. Migrations

- Highest existing number is **031** (`backend/db/migration_031_prediction_status_unavailable.sql`). The next migration is **032**. Number 013 is intentionally missing; `reviewed_migrations.py:124-128` reserves it.
- Runner: `backend/db/migrate.py`
  - default dry run; `--apply` only
  - refuses DROP, TRUNCATE, ALTER COLUMN TYPE, ADD CONSTRAINT, DELETE without WHERE, UPDATE without a nearby WHERE (`migrate.py:36-43, 88-102`)
  - refuses CREATE TABLE/ADD COLUMN/CREATE INDEX without IF NOT EXISTS (`migrate.py:93-102`)
  - one transaction per file, checksum recorded in `applied_migrations` (`migrate.py:222-232, 264-309`)
  - a checksum mismatch is reported, never overwritten (`docs/db-migrations.md:51-60`)
- Review allowlist: `backend/db/reviewed_migrations.py` pins the exact bytes of migrations the scanner refuses. A changed file stops matching (`reviewed_migrations.py:1-20, 131-137`). Do not edit applied migrations; add new ones.
- RLS convention: new tables must `ENABLE ROW LEVEL SECURITY`, revoke PUBLIC/anon/authenticated and grant service_role, following migration 007 (`backend/db/migration_007_rls_lockdown.sql:1-18`) and the new-table access block in 021 (`migration_021_post_metric_snapshots.sql:86-94`). No policies means only the service role can read/write, which matches the app's server-side access model.
- Down files: recent table migrations include a matching `_down.sql` (030, 031, 028, 029 is the exception with no down because it only adds a column/index). New Product Intel table migrations should include down files for manual rollback; `migrate.py` never applies them.
- Database availability rule: the only DDL target available here is the production Supabase project unless the owner provides a disposable/local one. Phase B must not apply anything to production without explicit approval. The safe local path is a disposable Postgres via `SUPABASE_DB_URL`/`DATABASE_URL` and `python -m db.migrate --apply`, as the repo requires.

---

## 8. v4 evidence and what can be reused

Evidence files under `docs/product-intel/` (raw v4 data must stay untracked):

- `product_intel_colab_v4.ipynb` — reference implementation; code cell 2 contains all functions.
- `product_intel_v4_results.json` — 17 store summaries, matching report, validation report, own stock audit.
- `products_*.csv`, `variants_*.csv`, `matches_*.csv`, `own_js_probe.csv`, `pages_*.jsonl`, `urls_*.csv` — test-time extracts.

Useful reference points:

- Polite client: robots.txt, 1.05 s per host, capped reads (`ipynb` lines 103-211).
- Shopify feed and Woo Store API readers (`ipynb` lines 430-504). The Shopify reader stops on a short/empty page; the Woo reader compares with `X-WP-Total`.
- Shopify and Woo normalisers (`ipynb` lines 508-600).
- JSON-LD/custom page capture and verdicts (`ipynb` lines 269-387, 1146-1261). These are **sampling** helpers, not full catalogue readers.
- Brand alias table, sizing/edition parsing and title matcher (`ipynb` lines 637-785, 885-940). `STRONG, WEAK = 0.75, 0.55` at line 42.
- Barcode probe and own stock audit (`ipynb` lines 1670-1849).
- v4 counts: 1,006 requests, 640 s, 208.8 MB, no blocked hosts, 975 HTTP 200 + 8 HTTP 404 + 23 HTTP 304 (`results.json.meta`). These are test-time values; the first real run recomputes them.
- v4 store routes and item counts (`results.json.summary`): 11 Shopify, 3 WooCommerce, 3 custom; 16,880 items across 17 domains (test-time; the spec rounds this to about 16,900).
- v4 matcher validation: strong precision 93.2% on libertystore -> essentials, 96.1% on libertystore -> realcosmetics, 90.9% on essentials -> realcosmetics; the report itself notes the sample and the barcode-vs-name limits (`results.json.report.validation`).

What must not be copied blindly:

- The custom sampler and its 12-page cap.
- The single-page `country=LK` read.
- Title-only matching as a production decision. v4's `classify` is useful evidence for Strong/Weak and conflict classes, but the spec's barcode priority, review queue, Strict/Expanded modes, evidence capture and recorded decisions are new.
- The one-variable-product Woo probe: v4 only probes the first variable product (`ipynb` lines 1519-1546), while the spec needs all 41 variable products read individually.

---

## 9. Proposed module layout

### 9.1 Backend

Keep extraction, normalisation, matching and orchestration separate; routes stay in Next.js, not Python.

```
backend/product_intel/
  __init__.py
  config.py                 # store/route constants, tolerance defaults, spend cap, page sizes
  store_registry.py         # read product_intel_stores, route/selection rules
  polite_http.py            # robots, 1 req/s/host, UA, caps, Blocked/Partial result types
  extract/
    __init__.py
    shopify.py              # feed pagination, country=LK own read, .js reader, barcode backfill
    woocommerce.py          # Store API, X-WP-Total, per-variable-product reads
    custom/
      __init__.py
      beautyharbour.py      # full JSON-LD sitemap pass
      hibeauty.py           # visible-price pass
      watsans.py            # full JSON-LD sitemap pass, optional brand scope
  normalise.py              # brand keys/aliases, size/unit price, edition, exclusions, GTIN
  matching.py               # candidate generation, Strict/Expanded, hard rules, evidence
  scans.py                  # scan/store status + scope computation, finalizer, progress
  queue.py                  # enqueue scans, domain lock handling, wake/stop
  events.py                 # baseline + change-log rules
  brand_presence.py         # matrix states, brand listings, reliable-source rules
  thumbnails.py             # fetch/resize/store small thumbnails and metadata
  apify_fallback.py         # opt-in fallback, spend ledger, US$0 refusal
  repository.py             # Supabase reads/writes for the module
  worker.py                 # entry called by worker.runner for run_type product_intel_scan
```

The only existing backend file that should change is `backend/worker/runner.py` (branch on `run_type`, per-run deadline override, product-intel finalizer/recovery hook). If the per-run deadline is rejected, use page chunking and keep `runner.py` unchanged except for the run-type branch.

### 9.2 Frontend

```
frontend/src/app/product-intel/
  page.jsx                  # tab shell, header, Scan button, trust control
  OverviewTab.jsx
  PriceComparisonTab.jsx
  BrandPresenceTab.jsx
  PriceChangesTab.jsx
  ReviewQueueTab.jsx
  StoresScansTab.jsx
  ScanDialog.jsx            # store table, estimates, watsans scope, cost, confirmation
  ScanProgressDialog.jsx    # reuse CheckProgressDialog behaviour
  StopProductScanDialog.jsx # reuse StopScanDialog behaviour
  MatchTrustControl.jsx
  HowMatchingWorks.jsx      # 72.8% drawer + per-store breakdown
  StoreChip.jsx
frontend/src/lib/productIntel/
  api.js                    # fetch contracts and error translation
  kpi.js                    # KPI math + partition checks
  filters.js                # filter/sort/page state, URL serialisation
  trust.js                  # Strict/Expanded labels and coverage text
  format.js                 # LKR, percentages, age, unit price/dash rules
  review.js                 # queue decisions and evidence formatting
  stores.js                 # scan estimates, status chips, route labels
  urlState.js               # tab/filters/sort/page/trust read/write
frontend/src/app/api/product-intel/
  overview/route.js
  prices/route.js
  brands/route.js
  changes/route.js
  review/route.js
  review/[id]/route.js
  stores/route.js
  scans/route.js
  scans/[id]/route.js
  scans/[id]/stop/route.js
  scans/estimate/route.js
frontend/src/app/components/NavLinks.jsx        # add the item
```

Use `getCurrentUser()` in the review and stop routes; store `user.id` only.

---

## 10. Draft DDL (migrations 032 onward)

Every table below follows the repo's RLS convention: `ENABLE ROW LEVEL SECURITY`, revoke PUBLIC/anon/authenticated, grant to `service_role`. Checks are inline in `CREATE TABLE` so the migration scanner does not treat them as `ADD CONSTRAINT`. Each table migration should have a matching `_down.sql` for manual rollback.

### 10.1 `032_product_intel_stores.sql`

One row per webstore. This is deliberately separate from `competitors`.

```sql
CREATE TABLE IF NOT EXISTS public.product_intel_stores (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    domain TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    is_own BOOLEAN NOT NULL DEFAULT false,
    platform TEXT NOT NULL CHECK (platform IN ('shopify', 'woocommerce', 'custom')),
    extraction_route TEXT NOT NULL,
    base_url TEXT NOT NULL,
    feed_origin TEXT,
    brand_source TEXT NOT NULL DEFAULT 'unknown'
        CHECK (brand_source IN ('vendor', 'brand_taxonomy', 'title_derived', 'category_derived', 'unknown')),
    barcode_source TEXT NOT NULL DEFAULT 'none'
        CHECK (barcode_source IN ('feed', 'js', 'none')),
    stock_source TEXT NOT NULL DEFAULT 'unknown'
        CHECK (stock_source IN ('feed', 'country_lk_feed', 'js', 'page', 'jsonld', 'unknown')),
    default_scope TEXT NOT NULL DEFAULT 'full_catalogue'
        CHECK (default_scope IN ('full_catalogue', 'brand_scoped', 'tracked')),
    brand_scope_available BOOLEAN NOT NULL DEFAULT false,
    background_job BOOLEAN NOT NULL DEFAULT false,
    is_enabled BOOLEAN NOT NULL DEFAULT true,
    apify_fallback_enabled BOOLEAN NOT NULL DEFAULT false,
    politeness JSONB NOT NULL DEFAULT '{"requests_per_second": 1, "robots": true}'::jsonb,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

Seed 17 rows with `ON CONFLICT (domain) DO NOTHING`: the 11 Shopify stores, the 3 WooCommerce stores, the 3 custom stores, plus `cosmetics.lk` (`base_url = https://u71ajc-11.myshopify.com`, `stock_source = country_lk_feed`, `barcode_source = js`). `watsans.lk` gets `default_scope = brand_scoped`, `brand_scope_available = true`, `background_job = true`; `beautyharbour.lk` and `watsans.lk` get `background_job = true`.

### 10.2 `033_product_intel_scans.sql`

The parent scan identity plus one result row per selected store.

```sql
CREATE TABLE IF NOT EXISTS public.product_intel_scans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    mode TEXT NOT NULL CHECK (mode IN ('full_catalogue', 'tracked')),
    scope TEXT NOT NULL CHECK (scope IN ('full_catalogue', 'brand_scoped', 'tracked')),
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'complete', 'partial', 'failed', 'stopped')),
    requested_store_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    triggered_by UUID,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    stop_requested_at TIMESTAMPTZ,
    stop_requested_by UUID,
    cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
    apify_enabled BOOLEAN NOT NULL DEFAULT false,
    apify_cap_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.product_intel_store_scans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scan_id UUID NOT NULL REFERENCES public.product_intel_scans(id) ON DELETE CASCADE,
    store_id UUID NOT NULL REFERENCES public.product_intel_stores(id),
    queue_run_id UUID,
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('not_checked', 'queued', 'running', 'complete', 'partial', 'blocked', 'failed')),
    scope TEXT NOT NULL CHECK (scope IN ('full_catalogue', 'brand_scoped', 'tracked')),
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    pages_attempted INTEGER NOT NULL DEFAULT 0,
    pages_read INTEGER NOT NULL DEFAULT 0,
    records_read INTEGER NOT NULL DEFAULT 0,
    expected_records INTEGER,
    price_parse_rate NUMERIC(5, 2),
    duration_sec INTEGER,
    request_count INTEGER NOT NULL DEFAULT 0,
    cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
    http_status INTEGER,
    error_class TEXT,
    errors JSONB NOT NULL DEFAULT '[]'::jsonb,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (scan_id, store_id)
);

CREATE INDEX IF NOT EXISTS product_intel_store_scans_store_time_idx
    ON public.product_intel_store_scans (store_id, finished_at DESC);
CREATE INDEX IF NOT EXISTS product_intel_store_scans_scan_idx
    ON public.product_intel_store_scans (scan_id, status);
```

`queue_run_id` points at the `scraper_runs` row that owns the domain lock. There is no second unique lock here; the active `scraper_runs.scope_key` is the lock.

### 10.3 `034_product_intel_catalog.sql`

Current state for our catalogue and every competitor offer.

```sql
CREATE TABLE IF NOT EXISTS public.product_intel_own_products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.product_intel_stores(id),
    external_product_id TEXT NOT NULL,
    handle TEXT,
    title TEXT NOT NULL,
    vendor TEXT,
    brand_key TEXT,
    product_type TEXT,
    source_url TEXT NOT NULL,
    image_source_url TEXT,
    first_seen_scan_id UUID REFERENCES public.product_intel_scans(id),
    last_seen_scan_id UUID REFERENCES public.product_intel_scans(id),
    last_observed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (store_id, external_product_id)
);

CREATE TABLE IF NOT EXISTS public.product_intel_own_variants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    own_product_id UUID NOT NULL REFERENCES public.product_intel_own_products(id) ON DELETE CASCADE,
    external_variant_id TEXT NOT NULL,
    sku TEXT,
    barcode TEXT,
    manufacturer_code TEXT,
    title TEXT,
    options JSONB NOT NULL DEFAULT '{}'::jsonb,
    size_text TEXT,
    size_value NUMERIC(12, 3),
    size_unit TEXT CHECK (size_unit IN ('ml', 'l', 'g', 'kg', 'count')),
    country_edition TEXT,
    regular_price_text TEXT,
    sale_price_text TEXT,
    currency TEXT NOT NULL DEFAULT 'LKR',
    price_lkr NUMERIC(12, 2),
    compare_at_lkr NUMERIC(12, 2),
    effective_price_lkr NUMERIC(12, 2),
    stock_state TEXT NOT NULL DEFAULT 'unknown'
        CHECK (stock_state IN ('in_stock', 'out_of_stock', 'unknown')),
    stock_source TEXT,
    source_url TEXT NOT NULL,
    extraction_route TEXT,
    scan_id UUID REFERENCES public.product_intel_scans(id),
    scan_scope TEXT,
    observed_at TIMESTAMPTZ,
    manual_exclusion_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (own_product_id, external_variant_id)
);

CREATE TABLE IF NOT EXISTS public.product_intel_offers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.product_intel_stores(id),
    external_product_id TEXT NOT NULL,
    external_variant_id TEXT,
    variant_key TEXT NOT NULL DEFAULT '',
    handle TEXT,
    title TEXT NOT NULL,
    brand_key TEXT,
    brand_raw TEXT,
    product_type TEXT,
    gtin TEXT,
    manufacturer_code TEXT,
    variant_text TEXT,
    size_text TEXT,
    size_value NUMERIC(12, 3),
    size_unit TEXT CHECK (size_unit IN ('ml', 'l', 'g', 'kg', 'count')),
    country_edition TEXT,
    source_url TEXT NOT NULL,
    extraction_route TEXT NOT NULL,
    scan_id UUID REFERENCES public.product_intel_scans(id),
    scan_scope TEXT,
    stock_state TEXT NOT NULL DEFAULT 'unknown'
        CHECK (stock_state IN ('in_stock', 'out_of_stock', 'unknown')),
    stock_source TEXT,
    regular_price_text TEXT,
    sale_price_text TEXT,
    original_price_text TEXT,
    currency TEXT NOT NULL DEFAULT 'LKR',
    price_lkr NUMERIC(12, 2),
    compare_at_lkr NUMERIC(12, 2),
    effective_price_lkr NUMERIC(12, 2),
    observed_at TIMESTAMPTZ,
    first_seen_scan_id UUID REFERENCES public.product_intel_scans(id),
    last_seen_scan_id UUID REFERENCES public.product_intel_scans(id),
    missing_full_scans INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (store_id, external_product_id, variant_key)
);

CREATE TABLE IF NOT EXISTS public.product_intel_thumbnails (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    own_product_id UUID REFERENCES public.product_intel_own_products(id) ON DELETE CASCADE,
    offer_id UUID REFERENCES public.product_intel_offers(id) ON DELETE CASCADE,
    storage_key TEXT NOT NULL,
    content_type TEXT NOT NULL DEFAULT 'image/webp',
    width INTEGER,
    height INTEGER,
    bytes INTEGER,
    source_url TEXT,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((own_product_id IS NOT NULL) <> (offer_id IS NOT NULL)),
    UNIQUE (own_product_id),
    UNIQUE (offer_id)
);

CREATE INDEX IF NOT EXISTS product_intel_offers_store_brand_idx
    ON public.product_intel_offers (store_id, brand_key);
CREATE INDEX IF NOT EXISTS product_intel_offers_store_price_idx
    ON public.product_intel_offers (store_id, effective_price_lkr);
CREATE INDEX IF NOT EXISTS product_intel_offers_gtin_idx
    ON public.product_intel_offers (gtin) WHERE gtin IS NOT NULL;
CREATE INDEX IF NOT EXISTS product_intel_offers_observed_idx
    ON public.product_intel_offers (store_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS product_intel_own_variants_brand_idx
    ON public.product_intel_own_variants (brand_key);
CREATE INDEX IF NOT EXISTS product_intel_own_variants_price_idx
    ON public.product_intel_own_variants (effective_price_lkr);
```

### 10.4 `035_product_intel_events.sql`

Current-state plus change log, never a full snapshot per scan.

```sql
CREATE TABLE IF NOT EXISTS public.product_intel_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.product_intel_stores(id),
    entity_type TEXT NOT NULL CHECK (entity_type IN ('offer', 'own_variant')),
    offer_id UUID REFERENCES public.product_intel_offers(id) ON DELETE CASCADE,
    own_variant_id UUID REFERENCES public.product_intel_own_variants(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL CHECK (event_type IN (
        'new_product', 'price_increase', 'price_decrease',
        'discount_started', 'discount_ended', 'sold_out', 'back_in_stock',
        'removed_product'
    )),
    previous_value JSONB,
    current_value JSONB,
    change_pct NUMERIC(9, 3),
    change_lkr NUMERIC(12, 2),
    scan_id UUID REFERENCES public.product_intel_scans(id),
    observed_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((offer_id IS NOT NULL) <> (own_variant_id IS NOT NULL)),
    UNIQUE (scan_id, event_type, entity_type, offer_id, own_variant_id)
);

CREATE INDEX IF NOT EXISTS product_intel_events_store_time_idx
    ON public.product_intel_events (store_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS product_intel_events_type_time_idx
    ON public.product_intel_events (event_type, observed_at DESC);
CREATE INDEX IF NOT EXISTS product_intel_events_offer_time_idx
    ON public.product_intel_events (offer_id, observed_at DESC);
```

A product price-history chart counts valid store snapshots from `product_intel_store_scans` and plots the event points; it does not need a full price row for every scan.

### 10.5 `036_product_intel_matching.sql`

Matches, review decisions, aliases, exclusions and brand listings.

```sql
CREATE TABLE IF NOT EXISTS public.product_intel_matches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    own_variant_id UUID NOT NULL REFERENCES public.product_intel_own_variants(id) ON DELETE CASCADE,
    store_id UUID NOT NULL REFERENCES public.product_intel_stores(id),
    offer_id UUID NOT NULL REFERENCES public.product_intel_offers(id) ON DELETE CASCADE,
    confidence TEXT NOT NULL CHECK (confidence IN (
        'barcode_verified', 'confirmed', 'manufacturer_code',
        'name_strong', 'name_medium', 'name_weak', 'barcode_conflict'
    )),
    state TEXT NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending', 'accepted', 'rejected', 'sibling')),
    reason TEXT NOT NULL CHECK (reason IN (
        'medium_name', 'weak_name', 'barcode_conflict', 'size_ambiguous',
        'edition_unverified', 're_review', 'strong_name', 'barcode', 'manufacturer_code'
    )),
    evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
    evidence_hash TEXT NOT NULL,
    first_seen_scan_id UUID REFERENCES public.product_intel_scans(id),
    last_seen_scan_id UUID REFERENCES public.product_intel_scans(id),
    reviewed_by UUID,
    reviewed_at TIMESTAMPTZ,
    review_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (own_variant_id, store_id, offer_id)
);

CREATE TABLE IF NOT EXISTS public.product_intel_review_decisions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    match_id UUID NOT NULL REFERENCES public.product_intel_matches(id) ON DELETE CASCADE,
    decision TEXT NOT NULL CHECK (decision IN ('confirm', 'reject', 'different_variant', 'undo')),
    previous_state TEXT,
    evidence_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    reviewer_id UUID NOT NULL,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.product_intel_brand_aliases (
    alias_key TEXT PRIMARY KEY,
    canonical_key TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.product_intel_exclusion_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rule_key TEXT NOT NULL UNIQUE,
    rule_type TEXT NOT NULL CHECK (rule_type IN (
        'sku_prefix', 'title_regex', 'zero_price', 'non_product', 'non_lkr', 'manual'
    )),
    pattern TEXT,
    reason TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.product_intel_brand_listings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.product_intel_stores(id) ON DELETE CASCADE,
    brand_key TEXT NOT NULL,
    listing_url TEXT NOT NULL,
    scan_id UUID REFERENCES public.product_intel_scans(id),
    detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (store_id, brand_key)
);

CREATE INDEX IF NOT EXISTS product_intel_matches_queue_idx
    ON public.product_intel_matches (state, confidence, created_at);
CREATE INDEX IF NOT EXISTS product_intel_matches_own_idx
    ON public.product_intel_matches (own_variant_id, state);
CREATE INDEX IF NOT EXISTS product_intel_review_decisions_match_idx
    ON public.product_intel_review_decisions (match_id, created_at DESC);
```

Seed aliases from v4 (`lorealparis`, `lorealprofessionnel`, `lorealprofessional` -> `loreal`) and the predefined exclusion rules: `BU` SKU prefix, bundle-like title regex, zero/missing price, non-product title (Beauty Consultation), non-LKR. Manual exclusion is `own_variants.manual_exclusion_reason` plus an audit row if needed.

### 10.6 `037_product_intel_spend.sql`

Paid fallback ledger; default cap US$0 means no call is allowed.

```sql
CREATE TABLE IF NOT EXISTS public.product_intel_spend_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scan_id UUID REFERENCES public.product_intel_scans(id) ON DELETE SET NULL,
    store_id UUID REFERENCES public.product_intel_stores(id) ON DELETE SET NULL,
    workload TEXT NOT NULL DEFAULT 'product_intel',
    actor_id TEXT,
    apify_run_id TEXT,
    estimated_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
    actual_usd NUMERIC(12, 6),
    status TEXT NOT NULL CHECK (status IN ('refused', 'started', 'completed', 'failed')),
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS product_intel_spend_ledger_created_idx
    ON public.product_intel_spend_ledger (created_at DESC);
```

No KPI table. KPI values are derived per request from the current-state tables (one read-only SQL function or the frontend service), with the spec's identity checks enforced in code. The Phase B tests must prove `M + No comparable offer + Could not verify + Excluded = T`, the price-position rows sum to A, and all KPI denominators are computed only from available comparable offers. A SQL function is preferred if the 17k-row pagination becomes a performance or correctness risk; the audit does not presuppose that choice.

---

## 11. Scan identity and locking design (summary)

1. API creates `product_intel_scans` (parent) and one `product_intel_store_scans` per selected store (all 17 by default).
2. For each store, API attempts to insert a `scraper_runs` row with `run_type='product_intel_scan'`, `platform='all'`, `target=<domain>`, `scope_key=product_intel_scan:all:<domain>`, `details={scan_id, store_id, mode, scope, soft_deadline_sec}`.
3. A `23505` means that domain is already queued/running. That store's result is `not_checked` with the reason; the parent scan continues for the other stores.
4. After at least one queue row exists, call `wakeWorkerSafely` after the response. The worker starts, claims one row with `FOR UPDATE SKIP LOCKED`, and branches to the Product Intel handler.
5. The handler marks the store scan running, reads according to its route and scope, observes a polite soft deadline, updates the current-state tables, writes thumbnail metadata for matched products, computes events only under the allowed rules, updates the store scan result, and marks the queue row success/partial/error.
6. The handler calls an idempotent finalizer. When no sibling store scan is queued/running, it computes the parent status and finished time.
7. Stop sets `stop_requested_at/by` and a cancel flag in the active queue row details under a conditional update. The handler checks between pages/requests and finishes the store as Partial; queued stores become not_checked/stopped. The stop action stores `user.id`, never email or name.
8. Idle exit is unchanged. A queued store row keeps the worker alive; a running store is inline and cannot be exited by the idle policy. The only worker change proposed is the per-run soft/hard deadline override and its reaper awareness, which will be reported at CHECKPOINT 2.

---

## 12. Files to create or change

### Backend

- `backend/db/migration_032_product_intel_stores.sql` + `_down.sql`
- `backend/db/migration_033_product_intel_scans.sql` + `_down.sql`
- `backend/db/migration_034_product_intel_catalog.sql` + `_down.sql`
- `backend/db/migration_035_product_intel_events.sql` + `_down.sql`
- `backend/db/migration_036_product_intel_matching.sql` + `_down.sql`
- `backend/db/migration_037_product_intel_spend.sql` + `_down.sql`
- `backend/product_intel/__init__.py`
- `backend/product_intel/config.py`
- `backend/product_intel/store_registry.py`
- `backend/product_intel/polite_http.py`
- `backend/product_intel/extract/__init__.py`
- `backend/product_intel/extract/shopify.py`
- `backend/product_intel/extract/woocommerce.py`
- `backend/product_intel/extract/custom/__init__.py`
- `backend/product_intel/extract/custom/beautyharbour.py`
- `backend/product_intel/extract/custom/hibeauty.py`
- `backend/product_intel/extract/custom/watsans.py`
- `backend/product_intel/normalise.py`
- `backend/product_intel/matching.py`
- `backend/product_intel/scans.py`
- `backend/product_intel/queue.py`
- `backend/product_intel/events.py`
- `backend/product_intel/brand_presence.py`
- `backend/product_intel/thumbnails.py`
- `backend/product_intel/apify_fallback.py`
- `backend/product_intel/repository.py`
- `backend/product_intel/worker.py`
- `backend/worker/runner.py` (only the `product_intel_scan` branch, per-run deadline override and finalizer hook; no idle-exit change)
- `backend/tests/test_product_intel_http.py`
- `backend/tests/test_product_intel_shopify.py`
- `backend/tests/test_product_intel_woocommerce.py`
- `backend/tests/test_product_intel_custom.py`
- `backend/tests/test_product_intel_normalise.py`
- `backend/tests/test_product_intel_matching.py`
- `backend/tests/test_product_intel_scans.py`
- `backend/tests/test_product_intel_events.py`
- `backend/tests/test_product_intel_migrations.py`
- `backend/tests/fixtures/product_intel/` (small samples derived from the v4 CSVs; no full raw dataset)

### Frontend

- `frontend/src/app/product-intel/page.jsx`
- `frontend/src/app/product-intel/OverviewTab.jsx`
- `frontend/src/app/product-intel/PriceComparisonTab.jsx`
- `frontend/src/app/product-intel/BrandPresenceTab.jsx`
- `frontend/src/app/product-intel/PriceChangesTab.jsx`
- `frontend/src/app/product-intel/ReviewQueueTab.jsx`
- `frontend/src/app/product-intel/StoresScansTab.jsx`
- `frontend/src/app/product-intel/ScanDialog.jsx`
- `frontend/src/app/product-intel/ScanProgressDialog.jsx`
- `frontend/src/app/product-intel/StopProductScanDialog.jsx`
- `frontend/src/app/product-intel/MatchTrustControl.jsx`
- `frontend/src/app/product-intel/HowMatchingWorks.jsx`
- `frontend/src/app/product-intel/StoreChip.jsx`
- `frontend/src/app/components/NavLinks.jsx` (edit)
- `frontend/src/lib/productIntel/api.js`
- `frontend/src/lib/productIntel/kpi.js`
- `frontend/src/lib/productIntel/filters.js`
- `frontend/src/lib/productIntel/trust.js`
- `frontend/src/lib/productIntel/format.js`
- `frontend/src/lib/productIntel/review.js`
- `frontend/src/lib/productIntel/stores.js`
- `frontend/src/lib/productIntel/urlState.js`
- `frontend/src/app/api/product-intel/overview/route.js`
- `frontend/src/app/api/product-intel/prices/route.js`
- `frontend/src/app/api/product-intel/brands/route.js`
- `frontend/src/app/api/product-intel/changes/route.js`
- `frontend/src/app/api/product-intel/review/route.js`
- `frontend/src/app/api/product-intel/review/[id]/route.js`
- `frontend/src/app/api/product-intel/stores/route.js`
- `frontend/src/app/api/product-intel/scans/route.js`
- `frontend/src/app/api/product-intel/scans/[id]/route.js`
- `frontend/src/app/api/product-intel/scans/[id]/stop/route.js`
- `frontend/src/app/api/product-intel/scans/estimate/route.js`
- `frontend/tests/productIntelKpi.test.mjs`
- `frontend/tests/productIntelFilters.test.mjs`
- `frontend/tests/productIntelContracts.test.mjs`
- `frontend/e2e/product-intel-first-scan.spec.mjs`
- `frontend/e2e/product-intel-price-check.spec.mjs`
- `frontend/e2e/product-intel-brand-investigation.spec.mjs`
- `frontend/e2e/product-intel-review.spec.mjs`
- `frontend/e2e/product-intel-failed-store.spec.mjs`
- `frontend/e2e/product-intel-url-state.spec.mjs`

### Docs

- `docs/product-intel/AUDIT.md` (this report)
- `docs/product-intel/UI_UX_SPEC.md` (approved source of truth, kept on the branch)
- `docs/product-intel/FIRST_RUN_REPORT.md` (Phase G deliverable, later)

Raw v4 CSVs, JSONL and ZIP stay untracked. Only small fixtures and reports are committed.

---

## 13. Test plan

### Backend (pytest, no network)

- **Polite HTTP**: robots disallow is not fetched and is recorded; 1 req/s per host, widened to 3 s for the rest of the client's life after a 429; different hosts can overlap; 429 is retried a bounded number of times with Retry-After honoured and a 45 s per-host wait budget, then Blocked; 401/403/CAPTCHA produce Blocked with no retry; timeout/parse break produces Partial/Failed; no proxy or evasion path.
- **Shopify**: pagination stops on short/empty page; a 250-row page requests the next; a short page is Complete; a soft deadline/stop is Partial; the own-store reader paginates `country=LK` until a short/empty page (five pages at test time); `.js` reader returns barcode/price/stock; missing barcode stays empty.
- **WooCommerce**: `X-WP-Total` equality is Complete; mismatch is Partial; variable products are read one by one; a failed variation read is recorded, not guessed.
- **Custom parsers**: beautyharbour/watsans/hibeauty report pages attempted/read and price/stock/SKU presence; every sitemap URL attempted for Complete; <95% price parse is Partial; robots/blocked behaviour.
- **Normalisation**: GTIN valid/invalid check digit; size ml/l/g/kg/count; unit price or dash; edition Same/Not stated/Unverified/Mismatch; brand alias; bundle/zero/non-product/non-LKR exclusions.
- **Matching**: barcode priority; two different valid barcodes never auto-match; manufacturer-code-only is Expanded until confirmed; different sizes/variants never exact; different brands never match; bundles never match singles; six Keune Tinta variants remain six records; Strict/Expanded candidate sets; evidence capture; queue reasons.
- **Status partition and KPI**: all four record statuses sum to all own records; Matched + none + could-not-verify + Excluded = T; cheaper + tie + we're-cheapest = A; competitor price index median; matched-none-available; low-sample and store bars; stale badge; identity failure returns an error state, not numbers.
- **Scan lifecycle**: parent + store rows; duplicate domain lock returns already-running; store status/scope computation; parent finalizer; stop marks Partial; no removal events on a first scan; removal only after two Complete Full scans; no stock events from Unknown; no events from blocked/failed/partial; tracked refresh cannot create removal events.
- **Migrations**: every new migration is idempotent under the repo scanner; RLS/revokes/grants present; down files reverse only the new objects; `db.migrate` dry run lists 032-037; no destructive statement in an up file.
- **API route contracts** (frontend node tests): filter parsing, pagination defaults 25/50/100, sort allow-list, trust mode, 401/400/409/500 shapes, reviewer id only, presigned thumbnail URL never logged.

### Frontend

- `npm run lint`
- `npm test` (unit tests for KPI math, URL state, filters, formatting, review state)
- `npm run e2e` (Playwright with the fake Supabase provider and auth setup)
- New specs: first scan (popup, progress, banner, baselines), price check (KPI deep link, expand, competitor link), brand investigation (search, cell state, panel), review (evidence, confirm/reject/different variant, barcode conflict disables confirm), failed store (red chip -> error list -> scan again), URL state (refresh/bookmark), empty/error states, responsive card view.
- Verify no test reads live storage; no test calls a live site (Phase G is the only live run).

### Final checks (repeated at every checkpoint)

- `git diff --name-only origin/main...HEAD` shows only expected paths; `git status` clean.
- Secret grep on new/changed files for token values and the Apify token prefix finds nothing.
- `cd backend && python -m pytest` (baseline in the current repo is 1097 passed, 32 skipped; re-run and record).
- `cd backend && ruff check .`
- `cd frontend && npm run lint && npm test && npm run e2e`
- Confirm no scheduled job, no deploy/hosting config change, no video-analyzer change.

---

## 14. Decisions requested at CHECKPOINT 1

1. Approve a separate `product_intel_stores` registry (17 seeded domains) instead of extending `competitors`.
2. Approve migrations 032-037 and their down files as the Phase B data layer.
3. Approve per-run Product Intel soft/hard deadlines (Option A) or choose page chunking (Option B); this is the only proposed worker behaviour change and it does not alter idle exit.
4. Approve a Product Intel store picker/scan dialog built from existing dialog primitives, rather than forcing the social `CompetitorPicker` to represent webstores.
5. Confirm that Apify fallback remains a ledger-only, default-off, US$0 implementation in v1 (no paid call is made in Phases B-G).
6. Confirm that raw v4 CSVs/JSONL/ZIP remain untracked and only small fixtures/reports are committed.
7. Confirm the local/dev database for Phase B and G3. The only database available in this environment is the production Supabase unless you provide a disposable one; no DDL will be applied to production without explicit approval.

No code was written and no network spend was incurred in Phase A.
