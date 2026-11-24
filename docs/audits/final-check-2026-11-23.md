# RUN 10 — Final Audit (read-only), 2026-11-23

Branch: `audit/final-check-2026-11` from `origin/main` (`c6fcc2f`).
Scope: product code was **not** modified. This run adds only `docs/audits/**` and
`frontend/e2e/audit/**`.

| | |
|---|---|
| Verdict | **READY WITH P1s** — nothing found blocks a *closed* internal go-live, but 3 P1 items are wrong-verdict / crash / stale-data risks that should ship before the team relies on it |
| Findings | P0 **0** · P1 **9** · P2 **21** |
| Evidence | every item below carries `file:line`, command output or a spec result |
| Tests this run | backend **1499 passed / 40 skipped** · frontend unit **870 passed** · Playwright **304 passed / 6 failed** (identical failure set on a second run once the port-54321 orphan was cleared — see H2) · ruff **clean** · eslint **0 errors / 120 warnings** · `next build` **OK (8 Turbopack warnings)** · `npm audit --omit=dev` **0 vulnerabilities** |
| Not verified | Vercel/Fly/Supabase/R2/Gemini/Apify dashboards, DNS, SMTP deliverability, backups, cost limits — see §4 |

---

## 1. Executive summary

The core wiring is in better shape than the brief anticipated. Auth is real Supabase
`getUser()` on every request (`src/middleware.js:35`), RLS is enabled on **every** public
table with `anon`/`authenticated` revoked (`backend/db/sql` lockdown DO-block,
verified again in `migration_007_rls_lockdown.sql`), the service-role key never reaches
the browser, verdict precedence is pinned by a shared case file asserted on both the
Python PDF and the JS app (`backend/tests/test_verdict_parity.py`,
`frontend/tests/verdictParity.test.mjs`), job claiming is atomic (`FOR UPDATE SKIP
LOCKED` + guarded `UPDATE`), and `npm audit --omit=dev` is clean.

What is actually wrong falls into four groups:

1. **A page that crashes on a partial API response.** Settings does
   `setSettingsData(sData)` with no merge (`src/app/settings/page.jsx:196`) and then
   reads `settingsData.brand.prohibitedClaims` (`:694`). Any response missing `brand`
   throws and the whole route falls to the error boundary — confirmed on all four
   viewports and in six different failure states (`state-matrix.json`, 565-byte body
   every time).
2. **Silent zero-substitution in the pipeline.** When the deterministic `qc_checks`
   stage raises, the orchestrator swaps in an empty issue block
   (`worker/orchestrator.py:1069-1076`) with **no warning row**, so the report says
   "Passed" while no check ran. `intelligence` does the same (`:1095`), and a failed
   `reporting` stage is not checked at all (`:1129-1130`).
3. **Data that outlives its storage.** `reports/` PDFs expire after 14 days
   (`backend/storage/s3.py:38,48`) while `reports.pdf_key` is permanent, so an older
   History row offers a download that 404s.
4. **Stale or unannounced state in the UI.** A failed report reload leaves the previous
   report on screen as if live (`freshness.json`), and an expired session shows
   "Authentication required" inline instead of redirecting — while the page keeps
   polling every 8 s.

### The 10 most important items

| # | Sev | Item |
|---|---|---|
| F-01 | P1 | Settings crashes on any partial `/api/settings` response |
| F-02 | P1 | `qc_checks` failure → empty issues, no warning, report reads as clean |
| F-03 | P1 | PDF presign leaks `err.message` (raw PostgREST/storage text) to the caller |
| F-04 | P1 | Report PDFs expire at 14 days but `pdf_key` never does → dead Export PDF |
| F-05 | P1 | Failed report reload keeps the stale report with no staleness hint |
| F-06 | P1 | Expired session shows a raw 401 string; no redirect to /login |
| F-07 | P1 | Stale-sync banner *replaces* the schedule text (breaks two tests, hides "Manual only") |
| F-08 | P1 | `prediction_status = "UNLOCKED"` even when the prediction stage raised |
| F-09 | P1 | Competitor-report PDF route is hard-disabled on Vercel (503 by design) |
| F-10 | P1 | `bearer` cron secret compared with `===` (not constant-time) |

---

## 2. Findings

Effort: **S** ≤ half a day, **M** ~1 day, **L** > 1 day. Confidence is my certainty that
the item is real as described.

### P0 — blocks go-live

None found. (The two things that *would* be P0 were checked and are correct: RLS/anon
access and the service-role key boundary — see §3.)

### P1 — fix before the team depends on it

| ID | Area | Title | Evidence | Impact | Fix | Effort | Conf |
|---|---|---|---|---|---|---|---|
| F-01 | Frontend / Settings | Page throws on a partial settings response | `src/app/settings/page.jsx:196` `setSettingsData(sData)` (no merge); read at `:694`, `:716`, `:736`. `state-matrix.json`: settings body is 565 bytes in `empty`, `500`, `401`, `offline`, `malformed`, `long-name`, `unicode`, `100-items` — all the error-boundary fallback. Sweep also captured `TypeError: Cannot read properties of undefined (reading 'prohibitedClaims')` at all 4 viewports (`sweep.json`) | Any API shape change, partial deploy, or RLS hiccup takes Settings fully down; the operator sees a blank page with no field-level error | `setSettingsData(prev => deepMerge(defaults, sData))`, or validate the shape and render a banner. Add a spec with a `{brand:{}}` body | S | high |
| F-02 | Worker | `qc_checks` failure becomes an empty, silent, *clean* result | `worker/orchestrator.py:1069-1076` substitutes `{items:[],check_count:0,...}` on `!checks_res.success` with no warning; `stage_runner.py:48-56` swallows the exception into `success=False`; `reportMapping.js:320` lists `qc_checks` in `DEGRADED_STAGES` but the *report* carries no warning so the UI never learns. `intelligence` identical at `:1095`; `reporting` result never read at `:1129-1130` | A report can read **Passed** when zero deterministic checks ran — the exact wrong-verdict class the project has been fighting | On stage failure append a `qc_checks_failure` warning (a `*_failure` type already forces `degraded` at `:1119-1124`). Same for `intelligence`; assert `report_res.success` | S | high |
| F-03 | Security / API | PDF route returns raw internal error text | `src/lib/reportExport.js:32` `` error: `Failed to query the report: ${err.message}` `` and `:70` `` `Storage error: ${err.message}` ``. The thrown message is the raw PostgREST text from `src/app/api/analyze/[jobId]/report/pdf/route.js:30` (`throw new Error(error.message)`) | Violates the project's own contract (`src/lib/apiError.js:4-8`: "the only 500 body the API returns"). Leaks table/column names and S3/provider text to any signed-in user | Route both through `internalError()` and return a fixed message | S | high |
| F-04 | Cost / Data | PDF object expires before the key that points at it | `backend/storage/s3.py:38` `LIFECYCLE_DAYS = 14`, `:48` `EXPIRING_PREFIXES` includes `"reports/"`; `reports.pdf_key` is written once and never cleared (`worker/runner.py:495-498`); `reportExport.js:31` returns 200 + presign whenever the key exists | Every report older than 14 days shows **Export PDF**, then the browser gets a 403/404 from storage. Silent data loss for the audit trail | Drop `reports/` from the expiry list (or give it a long rule); or null `pdf_key` on expiry and render "PDF expired". Whichever — the key and the object must agree | S | high |
| F-05 | Frontend / Analyzer | A failed report reload leaves the old report on screen as if live | `frontend/e2e/audit/freshness.spec.mjs` → `freshness.json`: `hadVerdictBefore=true`, `reportCalls=2`, `showsStaleReportAfterFailure=true`, `showsErrorAfterFailure=false` | The operator reads yesterday's verdict as today's. This is the "can it be stale without a visual hint" case in the brief, answered **yes** | On a failed reload: keep the data but set a "could not refresh, showing the last loaded copy at <time>" banner, or clear it | S | high |
| F-06 | Frontend / Auth | Expired session shows a raw 401 string, no redirect | `src/app/page.jsx:85-92` treats `!res.ok` (including 401) as a data error and shows `json.error` ("Authentication required"); `:100-106` keeps the 8 s interval running. `state-matrix.json` 401 row shows the text `Authentication r…` inline on all four pages | Session expiry looks like a data bug, not a sign-out. Every open tab keeps hammering the API with 401s | Central fetch wrapper: on 401, `router.replace('/login?next=…')` and stop polling | S | high |
| F-07 | Frontend / Competitors | The stale-sync banner **replaces** the schedule status | `src/app/competitors/page.jsx:880-893`: `staleSync ? "No sync for N days…" : (schedule.text \|\| "Manual only")`. Reproduced as the cause of two failing tests: `competitor-schedule-v5.spec.mjs:49` expects "Manual only" and `organic-feed-p6.spec.mjs:64` expects "Scheduled weekly: Sundays 03:00" | The operator can no longer see whether the schedule is manual or weekly exactly when it matters (nothing has synced) | Render both: schedule text, then the stale note on its own line | S | high |
| F-08 | Worker | Prediction stage failure is recorded as UNLOCKED with no prediction | `worker/orchestrator.py:1106-1108`: `job_artifacts["prediction"] = pred_res.output if pred_res.success else None` immediately followed by `job_artifacts["prediction_status"] = "UNLOCKED"` | The stored report claims predictions were unlocked while there are none; the UI then has a prediction-less "unlocked" card | `prediction_status = "UNAVAILABLE"` (or reuse an existing vocabulary value) when `not pred_res.success` | S | high |
| F-09 | Deploy / Competitors | Competitor-report PDF can never work in the deployed app | `src/app/api/competitors/reports/[reportId]/pdf/route.js:34-39`: `if (process.env.VERCEL) return 503 "PDF generation runs on the backend host, not on Vercel"`. It shells out to `python -m export.competitor_report_pdf` (`:47`) from a Next route | The Vercel app is the only frontend; the button therefore always fails in production | Render the PDF in the worker (same pattern as `reports/` for the analyzer) and presign it, or generate in a Python function host | M | high |

### P2 — polish / hygiene

| ID | Area | Title | Evidence | Fix | Effort | Conf |
|---|---|---|---|---|---|---|
| F-10 | Security | Cron secret compared non-constant-time | `src/lib/competitorSchedule.js:253` `header === \`Bearer ${secret}\`` | Use `constantTimeEqual` from `src/lib/adminAuth.js:18` | S | high |
| F-11 | Frontend | `StructuredSummary` imported, never rendered (dead component) | `src/app/analyzer/page.jsx:15` import; only other ref is the component itself. eslint: `'StructuredSummary' is defined but never used`. Causes two failing tests (`part-c-report-p39.spec.mjs:272,289` look for `prediction-summary`) | Either render it in the forecast card or delete the component + import and retire the two tests | S | high |
| F-12 | Frontend | No `aria-live` region anywhere | `state-matrix.json` a11y: `liveRegions=0` on all four pages; only `role="alert"` on Settings | Wrap async status/error text in `role="status" aria-live="polite"` | S | high |
| F-13 | Frontend | Upload limit text and server limit are separate constants | `analyzer/page.jsx` help text says "(… up to 200MB)"; `src/lib/s3Server.js:10` `DEFAULT_MAX_UPLOAD_MB = 300`; `MAX_UPLOAD_MB` is not in `frontend/.env.example`. Confirmed in `static-content.json` as a literal that never changes between datasets | Render `maxUploadMb` from the upload-url response instead of the literal | S | high |
| F-14 | Frontend | Dead tables in the schema (schema vs code, A3) | Zero real queries for `brand_rules`, `model_providers`, `analysis_stages`, `analysis_artifacts`, `error_events`, `presenter_performance` (grep for `.table("x")`/`from_("x")`/`INSERT INTO x`/`FROM x` across `backend/**/*.py` = 0 each) | Drop them in one reviewed migration, or document them as reserved | S | med |
| F-15 | Config | Settings fields that nothing enforces | `api/settings/route.js:330-344` writes `monthly_budget_ceiling` and `primary_vision_model`; `rules_compat.cost_block()` (`:230`) is **never called** by any module. Model is resolved only from env at `agents/base.py:219-231`. On Vercel the `.env` write is skipped entirely (`route.js:373`) | Point the reader at the value, or mark the fields read-only/"informational" | M | high |
| F-16 | Config | Documented-but-unread env vars | `GEMINI_CLASSIFIER_TIMEOUT_MS` (`backend/.env.example:76`), `PERSON_MATCH_MIN` (`:272`, comment says "not read yet"), `S3_ENDPOINT_URL_IAM` (`:41`) — no reader anywhere | Delete or implement | S | high |
| F-16b | Config | **Found in RUN 11b.** A numeric env var set to a blank string crashes the worker at import | `int(os.getenv(NAME, "60000"))` reads the blank line as the value and `int("")` raises. Reproduced by subprocess import in 8 modules: `agents/base.py:69`, `agents/classifier.py:28`, `competitors/apify_client.py:148-151`, `preprocessor/ocr_facts.py:61,76,77,80`, `preprocessor/scene_detect.py:18`, `scrapers/config.py:5,6,8`. `.env.example` ships blank lines deliberately | One shared blank/invalid-safe parser | S | high |
| F-31 | Backend tests | **Found in RUN 11b.** A unit test silently required a real API key, so it only passed on the owner's machine | `tests/test_model_and_usage_honesty.py:129` mocks `genai.Client` but not `GEMINI_KEY.get_key()`, which `preprocess/transcribe.py:186` calls first. Fails with `MissingProviderKeyError` on a clean checkout; reproduced on pristine `origin/main` | Stub the key lookup | S | med |
| F-32 | Frontend tests | **Found in RUN 11b.** The RUN 10 evidence collectors joined the regression sweep and write into tracked files | The main config is `testDir: "./e2e"`; PR #91 added `e2e/audit/*.spec.mjs`, so a plain `npx playwright test` went 326 → 394 and rewrote 70 tracked files under `docs/audits/final-check-assets/`. `page-sweep.spec.mjs` then failed with `UNKNOWN: unknown error, open …sweep.json` (two workers, one JSON). Their own `audit.config.mjs` says to run them explicitly | `testIgnore: "**/audit/**"` | S | high |
| F-33 | Frontend tests | **Found in RUN 11b.** A token-leak assertion sampled the URL once and raced hydration | `e2e/auth-invite-reset-r9.spec.mjs:110` read `page.url()` once; the strip is a client effect (`src/app/auth/confirm/page.jsx:227` → `history.replaceState`) that runs after hydration, so under load the assertion saw `token_hash` still present | `expect.poll()` with a 10 s budget | S | med |
| F-17 | Config | Read-but-undocumented env vars | `GEMINI_VIDEO_FPS` (`agents/base.py:236`), `WORKER_COMPETITOR_CHECK_HARD_TIMEOUT_SEC` (`worker/runtime_config.py:40`), `WORKER_WAKE_LOCK_FILE` (`frontend/src/lib/wakeWorker.js:26`), `DAILY_BUDGET_USD` missing from `frontend/.env.example` (`lib/costSummary.js:7` reads it) | Add to the `.env.example` files; the existing `tests/test_env_example_complete.py` guard should then also cover the frontend | S | high |
| F-18 | Config | Scheduler defaults disagree between doc and code | `backend/competitors/scheduler.py:18` defaults `COMPETITOR_SCHEDULE_HOUR` to `3`; `backend/.env.example:228` documents `2`; the Vercel cron fires `0 20 * * *` UTC = **01:30 Sri Lanka** (`frontend/vercel.json:7`). UI copy says "early morning" | One documented value, and make the cron hour match the copy | S | high |
| F-19 | Frontend | `NEXT_PUBLIC_ON_DEMAND_WORKER` is a server-only policy switch | `src/lib/onDemandWorker.js:17`, consumed by server routes only (`healthService.js:6`, status route, competitors routes) | Rename to `ON_DEMAND_WORKER` and keep the old name as a documented alias | S | med |
| F-20 | Backend | `scraper_runs.status = 'recovering'` is read but never written | `worker/deploy_gate.py:14` includes it in `SCRAPER_ACTIVE_STATUSES`; no producer in either codebase | Remove from the tuple or document the intent | S | med |
| F-21 | Backend | `analysis_jobs.status = 'waiting'` has no UI branch | Written by `begin_reclaim_processing_job`; `activeJobs.js:7` only counts `queued`/`running`, `analyzer/page.jsx` has no `waiting` branch | Treat `waiting` as running in both places and label it "recovering" | S | high |
| F-22 | Backend | `competitor_check_runs` invisible to health and to `deploy_gate.drain()` | `src/lib/healthService.js` `buildQueue` counts only `analysis_jobs` + `scraper_runs`; `deploy_gate.py:35-51` likewise | Include the third queue in both | S | med |
| F-23 | Deploy | No security headers on any response | `headers.json` records the **real** headers on `/login` and `/forgot-password`: all 8 of CSP, `X-Frame-Options`, `Referrer-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options`, `Permissions-Policy`, `COOP`, `CORP` are **missing**. `frontend/next.config.mjs` has no `headers()`; `vercel.json` has no `headers`; the only header set anywhere is `Referrer-Policy: no-referrer` for `/auth/confirm` (`middleware.js:17-19`) | Clickjacking and MIME-sniffing are unmitigated; no CSP is the real gap for a page that renders AI text | Add a `headers()` block; CSP needs the inline-style allowance this app uses (it styles with inline `style=` throughout) | M | high |
| F-24 | Frontend | Unbounded request bodies | Every `await request.json()` route has no cap; `analyze/route.js:112→154` buffers the whole multipart video **before** `validateUploadRequest`; `competitors/kpi/import/route.js:60` the same | Enforce `Content-Length` early, or stream. The presigned-PUT path is already the correct one — make the multipart branch dev-only | M | high |
| F-25 | Backend | PyMuPDF-dependent PDF tests always skip | `pytest -rs` totals 12 skips in `tests/test_report_polish.py` "could not import 'fitz'"; `fitz` (PyMuPDF) is not in `requirements.txt` | Add `pymupdf` to a `requirements-dev.txt` so the PDF layout has any automated cover at all | S | high |
| F-26 | Repo | Stray log file with control characters, untracked | `cosmetics-video-qc/C??Users?DEATHSEC?run3-report?b2-deploy.log` (git-untracked but present) | Delete locally; add a pattern to `.gitignore` | S | high |
| F-27 | Repo | Test-isolation weakness in the fake provider | `e2e/support/fakeSupabase.mjs:112` `usedTokens` and `:103-110` `passwords` are module state; `ensureFakeSupabase` reuses a listener on `EADDRINUSE` (`:279-287`). A leftover process on 54321 made **6 auth specs fail on run 2** that passed on run 1 (see H2) | Reset `usedTokens`/`passwords` in `test.beforeAll`, and fail loudly instead of swallowing `EADDRINUSE` | S | high |
| F-28 | Frontend | 12 `react-hooks/exhaustive-deps` warnings, several with real staleness risk | `analyzer/page.jsx:298,394` (missing `pollJobStatus`, `loadActiveJobs`); `competitors/page.jsx:452,467,474,488,499` (missing the three fetch functions); `PostLinkingPanel.jsx:86` (missing `fetchCheckpoints`); the rest are `useMemo` identity warnings in `AdDetailsDialog`, `SocialKpi`, `GrowthDialog`, `LeaderboardCard` | Wrap the fetchers in `useCallback` and add them to deps, or move them inside the effect | M | high |
| F-29 | Frontend | 100+ `no-unused-vars` warnings hide real dead code | 120 warnings total, ~105 are unused vars/imports (e.g. `Eye`, `Sparkles`, `Activity`, `verdictDisplay`, `triggeringAds`, `formatCount`, `fbFallback`) | Turn `no-unused-vars` from warn to error after one cleanup pass | M | high |
| F-30 | Docs | Docs that no longer match the code | `docs/competitor-intel-runbook.md:92-93` says `GOOGLE_ADS_BUDGET_USD` default 2.5 / `GOOGLE_ADS_MAX_ADS` 50; code is `0.50` / `10` (`competitors/google_ads.py:41,48`). `:3-5` still says all scans run locally. `docs/ci-cd.md:54` describes the migration warning correctly, but CI still cannot enforce order | Fix the two numbers and the "local only" sentence | S | high |

---

## 3. Verified OK (what was actually checked and found correct)

| Area | What was verified | Evidence |
|---|---|---|
| Auth on every API route | Middleware requires `getUser()` for every `/api/*` except a 5-entry exact-path public list; `/api/health/detail` re-checks the session in the handler; `/api/settings/keys` and `/api/prediction/unlink-post` enforce the admin override (timing-safe + rate-limited) | `src/middleware.js:35`, `src/lib/supabaseAuthMiddleware.js:8-14,87-113`, `src/lib/adminAuth.js:18-23`, `api/health/detail/route.js:18-24` |
| Public health payload | 7-key allow-list; no counts, ages, job ids or env names reach an anonymous caller | `src/lib/healthService.js:10-26` |
| RLS | Every public table gets `ENABLE ROW LEVEL SECURITY`; `anon`/`authenticated` revoked on all tables/sequences/functions with a probe that fails the migration if the revoke did not take | `backend/db/supabase_schema.sql` (`$defaults$`, `$enable_rls$` DO blocks), `migration_007_rls_lockdown.sql:8-59` |
| Service-role key | Server-only `supabaseServer.js`; browser uses the anon key via `@supabase/ssr`. No secret has a `NEXT_PUBLIC_` name | `src/lib/supabaseServer.js:5-29`, `src/lib/supabaseBrowser.js`, `frontend/.env.example:45` |
| Secrets in git | No `.env` ever committed in 639 commits (only `.env.example`); no key-shaped strings in tracked files (`git grep` for `AIza`, `sk-ant`, `BEGIN PRIVATE KEY` → only the project's own detector patterns) | `git log --all --diff-filter=A --name-only -- "*.env"` empty; `git rev-list --all --objects \| findstr .env` → `.env.example` only |
| XSS via AI text | `renderNarrativeMarkdown` escapes `& < > " '` **before** applying bold/italic/code and only emits `h4/p/ul/li/strong/em/code` | `src/lib/forecastNarrative.js:58-114` |
| Verdict parity | One shared case file asserted on both surfaces (Python PDF + JS app), including the exact production replay `job_91a3b5be` | `shared/verdict_cases.json`, `backend/tests/test_verdict_parity.py:46-94`, `frontend/tests/verdictParity.test.mjs` |
| Forecast honesty | `insufficient_data` locks the card; a built-in pool is labelled "…(not real data)"; no "now" fallback for the timing slot | `src/lib/forecastDisplay.js:1-40`, `src/lib/forecastNarrative.js:35-56` |
| Atomic job claim | `FOR UPDATE SKIP LOCKED` + guarded `UPDATE … WHERE status='queued'`; the client refuses a REST fallback if the RPC errors | `supabase_schema.sql:845-867`, `worker/job_claim.py:114-139` |
| Stuck-job recovery | Explicit liveness check reclaims a dead local worker's row on the next 60 s pass (not only after the 2100 s cutoff); `attempts < 3` then `failed` | `worker/runner.py:614-635`, `runtime_config.py:43-48` |
| Hard deadline | 1800 s default, enforced by `SIGKILL` so a wedged stage cannot run forever | `worker/hard_deadline.py:31-43`, `fly.toml` |
| Cancel vs completion | Single conditional `UPDATE`; exactly one writer wins; the loser gets 409 or "Lost job ownership" | `migration_018_analysis_job_cancellation.sql:9-17`, `job_claim.py:248`, `analyze/[jobId]/cancel/route.js` |
| Per-job cost caps | OCR $0.50 and AI-finders $0.30 checked against real usage; the daily gate blocks **new** claims | `preprocessor/ocr_facts.py:84-125`, `agents/ai_suggestions.py:24-40`, `worker/cost_router.py:96` |
| Price table dates | Promotional cutovers are date-aware, not baked in (`gemini-4-argon` → 2026-12-01, `gemini-3.8-flash` → 2027-01-01); unknown models report "unverified", never $0.0000 | `worker/cost_router.py:42-51,88-94` |
| Upload validation | Content-type allow-list, integer size, `MAX_UPLOAD_MB`, path traversal rejected, key must start with `uploads/<videoId>/` | `src/lib/s3Server.js:64-104`, `api/analyze/route.js:81-88` |
| SSRF | No route fetches a caller-supplied URL. `link-post` validates and stores only; the sole outbound `fetch` targets a fixed `api.machines.dev` | `api/prediction/link-post/route.js`, `src/lib/wakeWorker.js:166-183` |
| Filename sanitising | Both the key builder and the multipart path strip everything outside `[A-Za-z0-9._-]` | `src/lib/s3Server.js:68-74`, `api/analyze/route.js:163` |
| Error-body contract | 34 of 35 API routes return the generic `{error, requestId}` body from `internalError`, with only `F-03` breaking it | Routes audit, `src/lib/apiError.js` |
| Dependencies | `npm audit --omit=dev` → 0 vulnerabilities (info/low/moderate/high/critical all 0) | command output |
| Idle exit vs uptime monitor | A clean exit writes `clean_exit: true` and the health contract answers **200 standby**, so a monitor does not read a deliberate stop as an outage | `worker/runner.py:340-356`, `src/lib/healthContract.js:147-194` |
| No hardcoded content that pretends to be live | Dataset-diff across 4 surfaces with two disjoint fixtures: candidates are only legitimate constants (aspect ratios `16`, `200MB`, page sizes `25/50/100/250/1000`, `7d/30d/24h/72h`, `2+`) | `static-content.json` |
| Layout | 0 horizontal overflow, 0 images without `alt`, 0 unlabeled buttons/inputs, 0 clipped blocks at 1920/1440/1024/390 on every page | `sweep.json` |
| Focus visibility | 23–24 tab stops per page, **0** without a visible focus indicator | `state-matrix.json` a11y |
| Error text leakage under failure | 36 forced states (4 pages × 9 modes): 0 raw SQL/stack/env-name leaks reached the DOM | `state-matrix.json` (`leaks: []` on every row) |

---

## 4. Could not verify (needs owner)

| # | What | Exactly where to look |
|---|---|---|
| 1 | That the Vercel cron is actually configured and firing | Vercel → Project → **Cron Jobs**: is `/api/cron/competitor-scan` listed at `0 20 * * *`? Then **Logs** filtered to that path for the last 14 days. The 17-day stale-sync banner (`competitors/page.jsx:882`) is consistent with it *not* running, but the route requires `CRON_SECRET` (`competitorSchedule.js:252`), so an unset secret also yields 401 — check **Settings → Environment Variables → `CRON_SECRET`** first |
| 2 | That the scheduled *worker* never runs | `backend/competitors/scheduler.py` is a standalone `schedule` loop; the only `[processes]` entry is `worker = "python -m worker.runner"` (`fly.toml:27-28`) and the Dockerfile CMD is `worker.runner` (`Dockerfile.worker:65`). Confirm no systemd timer / Fly second process runs it. If nothing does, the only schedule is the Vercel cron above |
| 3 | Real cost of the last 30 days | Supabase → `usage_events` grouped by `provider, model`; compare with Gemini/Apify/OpenRouter dashboards |
| 4 | Gemini `gemini-3.1-pro-preview` and the two promo rates | Google AI pricing page; the code bills `2.00/12.00` (`cost_router.py:23`) and treats the promo cliffs as UTC-midnight |
| 5 | Apify plan limits and whether Free caps results | Apify console → Plan; the runbook already notes Free may cap 5 items/run (`docs/competitor-intel-runbook.md:85`) |
| 6 | R2/Tigris lifecycle as deployed | `python -m storage.s3 --dry-run` prints the rule set; `docs/ops/lifecycle-before-2026-11-14.json` shows the *old* whole-bucket rule. F-04 assumes the new prefix-scoped rules are live — verify with `get_bucket_lifecycle_configuration` |
| 7 | Supabase backup/PITR status | Supabase → Settings → Database → Backups. No backup evidence exists in the repo |
| 8 | SMTP deliverability of invite/reset mail | Supabase → Auth → Email templates + SMTP settings; the templates are in `docs/auth-emails/` but the sending domain, SPF/DKIM and bounce handling are dashboard state |
| 9 | Fly machine sizing vs real peak RSS | `fly machine status`/`fly logs` for cgroup memory; `fly.toml:46-51` recommends `shared-cpu-2x`/4 GB "measure the first real run" |
| 10 | Whether the 300 MB limit is above the platform's own request cap | Vercel function payload limits vs `MAX_UPLOAD_MB`; the presigned-PUT path bypasses Vercel entirely, so only the multipart dev fallback is exposed |
| 11 | Whether `OPENROUTER_API_KEY`/`GEMINI_API_KEY_ADS` are set in production | Vercel env vars; if unset the ads verdict silently degrades to "Generated by rules" (`intelligence/ads_verdict.py`) |
| 12 | Real Gmail/Supabase rate limits for the invite flow | Supabase Auth → Rate Limits |

---

## 5. Proposed fix plan (runs of ≤ 8 related items)

**Run A — "no wrong verdicts" (highest risk, backend only).** F-02, F-08, F-21, F-22, F-20.
Scope: `worker/orchestrator.py` (warn on stage failure, honest `prediction_status`),
`worker/deploy_gate.py` + `src/lib/healthService.js` (third queue), `activeJobs.js` +
`analyzer/page.jsx` (`waiting`). Tests: one regression per stage asserting a `*_failure`
warning appears and the report is `degraded`; a health-contract case with a queued check.

**Run B — "stop the leaks and dead links" (small, security/data).** F-03, F-04, F-10, F-24.
Scope: `src/lib/reportExport.js`, `competitorSchedule.js`, `storage/s3.py` (or a
`pdf_key` expiry handler), early `Content-Length` checks. Tests: extend
`frontend/tests/apiErrorLeak.test.mjs`; a presign-after-14-days case; a
`constantTimeEqual` unit case.

**Run C — "the UI never lies about freshness" (frontend).** F-01, F-05, F-06, F-07, F-12.
Scope: `settings/page.jsx` (merge defaults + shape guard), `analyzer/page.jsx` (stale
banner, 401 redirect), `competitors/page.jsx` (render both texts), one `aria-live`
wrapper. Tests: Settings with `{brand:{}}`; the two existing specs must go green;
a 401-redirect spec.

**Run D — "dead code and config truth".** F-11, F-14, F-15, F-16, F-17, F-18, F-19, F-30.
Scope: delete `StructuredSummary` + its 2 tests; drop the 6 dead tables (one migration);
wire or relabel `primary_vision_model` / `monthly_budget_ceiling`; fix `.env.example`
both ways; align the cron hour. Tests: `test_env_example_complete.py` extended to the
frontend; the schedule parity tests already exist.

**Run E — "deploy and repo health".** F-09, F-23, F-26, F-27, F-28, F-29.
Scope: worker-rendered competitor PDF, `headers()` block, `.gitignore` entry + delete the
stray file, reset the fake-provider token state, `useCallback` pass over the 7 real
exhaustive-deps, unused-var cleanup then flip the rule to error. Tests: the full
Playwright suite twice (must be identical), a header assertion spec.

---

## 6. Appendices

### 6.1 Env var table (summary; full list from the inventory pass)

| Name | Read in | Documented | Required | Flag |
|---|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` / `_ANON_KEY` | `src/lib/supabaseServer.js:10`, `supabaseBrowser.js:12`, `supabaseAuthMiddleware.js:34-35` | both `.env.example` | yes | anon key is by design public; URL is also the server client's fallback |
| `SUPABASE_SERVICE_ROLE_KEY` | `src/lib/supabaseServer.js:11`, `backend/db/client.py:23` | both | yes | server-only, correct |
| `ADMIN_OVERRIDE_KEY` | `src/lib/adminAuth.js:26` | `frontend/.env.example:27` | for key edits | <12 chars silently disables admin |
| `CRON_SECRET` | `api/cron/competitor-scan/route.js:20` | `frontend/.env.example:56` | yes | unset ⇒ 401 (fails closed) |
| `GEMINI_API_KEY_VIDEO` | `backend/config/api_keys.py:76` | `backend/.env.example:60` | yes | no fallback to `GEMINI_API_KEY` |
| `GEMINI_MODEL` + 6 per-stage overrides | `agents/base.py:219-231` | `backend/.env.example:62-74` | no | default is the most expensive model |
| `GEMINI_VIDEO_FPS` | `agents/base.py:236` | **no** | no | **F-17** |
| `DAILY_BUDGET_USD` | `backend/worker/cost_router.py:145`, `src/lib/costSummary.js:7` | backend only | no | **F-17**; both sides default to 5 independently |
| `MAX_UPLOAD_MB` | `src/lib/s3Server.js:28` | `frontend/.env.example:79` | no | UI string disagrees — **F-13** |
| `WORKER_IDLE_EXIT_SEC` | `backend/worker/runner.py:119` | both | yes in prod | `0` silently defeats the on-demand model |
| `WORKER_COMPETITOR_CHECK_HARD_TIMEOUT_SEC` | `worker/runtime_config.py:40` | **no** | no | **F-17** |
| `QC_AI_FINDINGS` | `backend/config/qc_switch.py:89` | `backend/.env.example:263` | no | default `off`; the one fully wired toggle |
| `PERSON_MATCH_MIN` / `GEMINI_CLASSIFIER_TIMEOUT_MS` / `S3_ENDPOINT_URL_IAM` | — | yes | — | **F-16**, no reader |
| `FACEPP_API_KEY` / `_SECRET` / `_URL` | `backend/intelligence/facepp_client.py:18-20` | frontend only | no | Face++ was meant to be removed (plan P4.2) but the client is still present |

### 6.2 Route table

41 route files under `src/app/api/**`. All require a session via middleware except:
`/api/health` (public, 7-key allow-list) and `/api/cron/competitor-scan` (public,
`CRON_SECRET`). `+session` re-check: `analyze/active`, `competitors/stop`,
`settings/qc-ai-findings`, `health/detail`. `+admin`: `settings/keys` (GET/POST/DELETE),
`prediction/unlink-post`.

Gaps: `report/pdf` (**F-03**), `competitors/stop` (no `isUuid`), `prediction/checkpoints`,
`prediction/link-post`, `prediction/unlink-post`, `competitors/posts/watch` and
`competitors/check` accept unvalidated ids (500 instead of 400, no injection —
PostgREST parameterises).

### 6.3 Status vocabulary

`analysis_jobs.status` CHECK: `queued | running | waiting | completed | failed | cancelled`.
- Written: `queued` (insert + reclaim finish), `running` (claim RPC only), `waiting`
  (reclaim begin), `completed`/`failed` (`complete_job`), `cancelled` (cancel RPC).
- **`waiting` has no UI branch** (**F-21**); `activeJobs.js:7` drops it.
- `degraded` is *not* a `analysis_jobs.status` value — it is `reports.status` plus the
  heartbeat's `last_job_status`. Two vocabularies share the word.

`scraper_runs.status`: no CHECK. Values used: `queued`, `running`, `success`, `partial`,
`error`; `recovering` is **read but never written** (**F-20**). `run_type` is written as
both `competitor` and `competitor_posts` (tolerated by `ORGANIC_RUN_TYPES`).

`competitor_check_runs.status` CHECK: `queued | running | completed | failed | refused`.
`refused` is written only by the frontend refresh route. `competitor_reports.status`:
`ready | ai_unavailable`.

### 6.4 Wiring map (per action → handler → storage → worker → where shown)

| Action | Handler | Table / RPC | Worker step | Shown |
|---|---|---|---|---|
| Upload + Run | `api/analyze/upload-url` → presign PUT → `api/analyze` POST | `videos`, `analysis_jobs` (insert `queued`) | `claim_next_processing_job` → 8 stages | Analyzer progress + report |
| Watch (2 s poll) | `api/analyze/[jobId]/status` | reads `analysis_jobs` | writes `current_stage`/`progress_pct` | pipeline circle, active-job banner |
| Stop | `api/analyze/[jobId]/cancel` | `cancel_analysis_job` RPC | `JobCancelled` at the next of 9 checkpoints | "Analysis stopped…" notice |
| History row | `api/analyze/history` → `api/analyze/[jobId]/report` | `reports.full_report_json` | — | report view |
| Export PDF | `api/analyze/[jobId]/report/pdf` | `reports.pdf_key` → presign | worker renders before insert | **F-04** |
| AI finders toggle | `api/settings/qc-ai-findings` | `settings.qc_ai_findings` | read once per job (`orchestrator.py:87-97`) | Analyzer toggle (fully wired) |
| Tiktok Report | Analyzer tabs | `reports` per platform | vision/intelligence | tab panel |
| Competitor tabs / filters | `api/competitors`, `/ads`, `/kpi` | `competitor_posts`, `competitor_ads`, `post_metric_snapshots` | — | feed, cards, KPI |
| Check progress | `api/competitors/check` | `competitor_check_runs` → `scraper_runs` | `check_run.run_check` | dialog + report |
| Sync/Scrape | `api/competitors` POST → `backendLauncher` | `scraper_runs` insert | `worker` scraper claim | scan banner (**F-07**) |
| Schedule | `api/competitors/schedule` | `settings.competitor_schedule` | Vercel cron → `enqueueDueRuns` | schedule dialog |
| Dashboard cards | `api/dashboard`, `/growth` | aggregates | — | 4 stat cards + 3 panels |
| Settings cards | `api/settings`, `/keys`, `/competitors`, `/costs` | `settings`, `competitors`, `usage_events` | — | **F-01**, **F-15** |
| Password | Settings → PasswordCard | Supabase Auth `PUT /user` | — | card |

### 6.5 Polling inventory (per open tab)

| Source | Interval | Endpoint | Req/min | Notes |
|---|---|---|---|---|
| `SystemStatusBadge` (`components/SystemStatusBadge.jsx:60`) | 4 s | `/api/health/detail` | 15 | on **every** page (`layout.jsx`) |
| Analyzer job watch (`analyzer/page.jsx:264`) | 2 s | `/api/analyze/[id]/status` | 30 | only while a job is being watched |
| Analyzer active list (`:383-385`) | 5 s | `/api/analyze/active` | 12 | pauses when `document.hidden` |
| Dashboard (`app/page.jsx:102-104`) | 8 s | `/api/dashboard` | 7.5 | **does not** pause when hidden |
| Competitors feed (`competitors/page.jsx:477-488`) | 4 s running / 12 s idle | `/api/competitors` or `/ads` | 15 / 5 | pauses when hidden |
| Competitor check poll (`:632`) | 3 s | `/api/competitors/check/[id]` | 20 | only while the dialog is open |
| Settings countdown (`settings/page.jsx:182`) | 1 s | none (local) | 0 | render-only |

Per tab, idle on Dashboard: **~22.5 req/min**. On Competitors idle: **~20 req/min**.
5 tabs ≈ 110/min, 10 ≈ 220/min, 20 ≈ 440/min. The 4 s health poll alone is 15/min per
tab and is the single biggest contributor. I could not state the project's own Supabase
or Vercel request quotas (they are not in the repo), so I am not comparing against a
number I cannot cite.

### 6.6 Worker economics

`shared-cpu-2x` / 4 GB (`fly.toml:50-51`), `WORKER_IDLE_EXIT_SEC = 60` (`fly.toml:38`),
`restart.policy = "never"` (`:32-34`), no services. Woken by `POST /v1/apps/…/start`
(2 attempts, 3 s timeout), capped at 3 attempts per queued row with 30 s spacing
(`src/lib/wakeAttemptStore.js`). Cold start downloads no model (YAMNet is baked into the
image at `/opt/tfhub_modules`, `Dockerfile.worker:22,56-59`). I could not verify the
observed cold-start time or peak RSS without Fly access.

### 6.7 Static-content candidates

From `static-content.json` (two disjoint fixture sets, same surface):

| Surface | Identical data-bearing tokens | Verdict |
|---|---|---|
| Analyzer report | `16`, `200MB`, `MP4` | legitimate constants — but `200MB` is the wrong one (**F-13**) |
| Dashboard | `0.0%`, `2+`, `24h`, `30`, `30d`, `72h`, `7d` | legitimate labels/thresholds |
| Competitors | `1-1`, `100`, `1000`, `2026`, `25`, `250`, `30`, `50` | page-size + year labels |
| Settings | *(none — the page crashed in every state)* | **F-01** |

No hardcoded person/brand/date/email survived the diff. `Math.random` appears once, as a
`crypto.randomUUID` fallback for a client-side row key (`competitorStore.js:524-528`) —
correct use. One `dangerouslySetInnerHTML` exists (`analyzer/page.jsx:2144`) and its input
is escaped first (verified above).

### 6.8 Sweep summary (`sweep.json`)

24 records (6 pages × 4 viewports). 0 console errors on dashboard/analyzer/competitors/
login/forgot-password; **3 console errors on Settings at every viewport** (**F-01**).
0 page errors, 0 failed requests, 0 non-API 4xx/5xx, 0 horizontal overflow, 0 images
without `alt`, 0 unlabeled controls, 0 clipped text blocks. All pages settled inside the
8 s network-idle budget (max 1.6 s).

### 6.9 Screenshot index (`docs/audits/final-check-assets/screens/`)

- `sweep/` — `{page}-{viewport}.png` for 6 pages × 1920/1440/1024/390 (24 files)
- `static-content/` — `{surface}-set1.png`, `-set2.png`, `-empty.png`, `-failing.png`
- `state/` — `{page}-{mode}.png` for 4 pages × 9 states (36 files)
- `freshness/` — `analyzer-report-after-failed-reload.png`, `analyzer-status-500.png`

Machine-readable summaries next to the screenshots:
`sweep.json`, `static-content.json`, `state-matrix.json`, `freshness.json`, `headers.json`.

### 6.10 Test health (H2)

**Run 1:** 304 passed / 6 failed. **Run 2:** 298 passed / 12 failed. The 6 that differ are
all in `auth-invite-reset-r9.spec.mjs` and all failed with `page.waitForURL` timing out —
caused by a **leftover process holding port 54321** (the fake GoTrue provider). Its
one-shot tokens (`usedTokens`, `fakeSupabase.mjs:112`) and mutated passwords
(`:103-110`) are module state, so the second run re-used a poisoned provider. After
killing the orphan the failure set is the stable 6 (**F-27**).

The stable 6, triaged:

| Test | Verdict | Reason |
|---|---|---|
| `competitor-schedule-v5.spec.mjs:49` | **real bug** | expects "Manual only"; the stale-sync banner replaced it (**F-07**) |
| `organic-feed-p6.spec.mjs:64` | **stale test** | expects "Scheduled weekly: Sundays 03:00", a string that no longer exists anywhere in `src/`; the real copy is "Next scan: Sunday, early morning (Sri Lanka time)" (`competitorSchedule.js:144`) |
| `p25-ui.spec.mjs:99` | **stale test** | fixture uses a `data:` URI poster (`p25-ui.spec.mjs:29`); `AdMediaTile.jsx:29-30` only accepts `http`/`/` candidates, so no `<img>` renders. Either the filter should allow `data:` or the fixture should use `/e2e-assets/…`. Not a product bug |
| `part-c-report-p39.spec.mjs:183` (F6) | **stale test** | expects "Incomplete review" for a report with 2 Must-Fix. The approved precedence is Needs fixes > Incomplete review (`test_verdict_parity.py:7-9`), so "Needs fixes" is correct |
| `part-c-report-p39.spec.mjs:272` (F9) | **real bug** | `prediction-summary` never renders — `StructuredSummary` is imported and never used (**F-11**) |
| `part-c-report-p39.spec.mjs:289` (F9) | **real bug** | same as above |

**Skips:** 40 locally (CI expects 32). Exact count from `pytest -rs`, summed per file:

| File | Tests | Reason |
|---|---|---|
| `test_qc_defect_clips.py` | 14 | ffmpeg/ffprobe not on PATH |
| `test_report_polish.py` | 12 | `fitz` (PyMuPDF) not installed — **F-25** |
| `test_video_quality.py` | 8 | ffmpeg/ffprobe not on PATH |
| `test_audio_loudness.py` | 4 | ffmpeg not on PATH |
| `test_supabase_integration.py` | 1 | opt-in disposable project |
| `test_postgres_release_migrations.py` | 1 | needs `TEST_POSTGRES_DSN` |

Reconciled with `docs/ci-cd.md:434-445`, which states 1,062 passed / **32 skipped** without
ffmpeg and 1,088 / **6 skipped** with it. 32 = 2 opt-in + 26 ffmpeg + 4 YAMNet. So on this
machine 26 of the 32 are the ffmpeg set that CI does run, the 4 YAMNet tests *do* run here
(the gitignored `Test/ALL VIDEOS` is present), and the remaining 12 are PyMuPDF skips that
are silently lost on **every** runner including CI.

**Top 10 critical paths with no automated test:**
1. A real upload → worker → report end-to-end (all E2E is mocked).
2. The worker's `qc_checks`/`intelligence`/`reporting` failure paths (**F-02**).
3. Vercel cron → `enqueueDueRuns` → worker claim (only the pure function is tested).
4. PDF object → presign → download after the lifecycle expiry (**F-04**).
5. Settings rendering a partial API payload (**F-01**).
6. A 401 mid-session on any page (**F-06**).
7. The Fly wake path against a real machine (`wakeWorker.js` is unit-tested with a stub).
8. The competitor-report PDF route (returns 503 on Vercel — **F-09**).
9. `adminAuth` rate limiting against the real RPC.
10. The R2/S3 lifecycle configuration actually applied.

### 6.11 Gates

Run at the end of this audit, in this order:

```
git status --porcelain          → only docs/audits/** and cosmetics-video-qc/frontend/e2e/audit/**
ruff check .                    → All checks passed!
pytest -q                       → 1499 passed, 40 skipped (154 s)
npm run lint                    → 0 errors, 120 warnings
npm test                        → 870 pass, 0 fail
npm run build                   → ✓ Compiled successfully (8 Turbopack warnings)
npx playwright test             → 304 passed, 6 failed (the known set in 6.10)
npx playwright test (2nd)       → 298 passed, 12 failed — 6 extra, all from a stale
                                  fake-provider process on port 54321 (F-27)
npm audit --omit=dev            → 0 vulnerabilities (all severities)
```

**Confirmed for this run:** no product code changed (`git diff origin/main --stat` is empty
for tracked files; the only additions are the two allowed directories), no migration, no
paid or real external call (every spec mocks `/api/**`; the fake GoTrue provider on
`127.0.0.1:54321` served auth), no secret copied into this report, no deploy, no merge, and
no push to `main`.

Asset footprint: 83 files / 19.9 MB under `docs/audits/final-check-assets/` (PNG
screenshots dominate). If that is too heavy for the repository, the JSON summaries plus
`sweep/` alone would cut it to roughly a third with no loss of the recorded facts.

---

# RUN 11 — FIX STATUS (2026-11-23)

Branch `fix/final-audit-2026-11` from `origin/main` (`c6fcc2f`), 24 commits, not merged.
This is the only change to `docs/audits/**` in that branch; every other file is product
code or a test.

## Status of every finding

| ID | Status | Summary |
|---|---|---|
| F-01 | **fixed** | Settings deep-merges over complete defaults + shape validation + visible banner; 7-case Playwright spec. Follow-ups: a BOM I introduced was stripped, and `modelRouting` (not an editable section) is carried through explicitly — the regression `settings-p19` caught. |
| F-02 | **fixed** | `qc_checks` and `intelligence` failures append a `*_failure` warning → job degrades; `reporting` failure now fails the job. `qc_check_unavailable` unchanged. |
| F-03 | **fixed** | Both PDF-export branches return a fixed sentence + requestId; the route throws the error code, not the message; the leak guard now also scans handler libraries. |
| F-04 | **fixed (code)** | `reports/` removed from `EXPIRING_PREFIXES`; presign HEADs the object and answers 409 "This PDF has expired". Live bucket NOT touched — command below. |
| F-05 | **not a bug (verified)** | The audited path (open another History row after the API fails) DOES show an error. Pinned as e2e spec `f05-report-open-failure.spec.mjs`. No product change. |
| F-06 | **fixed** | One `sessionFetch` helper: 401 → `/login?next=…`, polling stops, never shows "Authentication required". Wired on all four pages. |
| F-07 | **fixed** | Schedule text always renders; the stale note is its own line. Two previously-red specs now green. |
| F-08 | **fixed** | Failed prediction records `UNAVAILABLE`; forecast card locks with "Prediction unavailable". |
| F-09 | **mitigated** | `pdfAvailable` capability on the payload, one shared predicate, disabled button + honest note. Worker-side rendering deliberately NOT built (design below). |
| F-10 | **fixed** | Constant-time compare via new `src/lib/constantTime.js` (runtime-neutral; the module is client-imported). |
| F-11 | **fixed (deleted)** | Confirmed `d48c017` replaced `StructuredSummary` on purpose. Component, `summaryText.js` and its test removed; F9 specs retargeted to the real markdown renderer. RUN 11b: the file is confirmed absent from `HEAD` and from disk; the last reference was a comment narrating its removal, now replaced with a plain description of the renderer. |
| F-12 | **fixed** | `role="alert"` for errors, `role="status" aria-live="polite"` for notices on all four pages. |
| F-13 | **fixed** | Hint renders the server's `maxUploadMb` (300 default). |
| F-14 | **documented** | 4 unreferenced tables listed as reserved in `docs/db-migrations.md`. Nothing dropped. `analysis_stages` excluded (cleanup.py uses it); `brand_rules` noted as a JSON key. |
| F-15 | **verified + pinned** | UI already said "Not enforced"/read-only correctly; regression test added. Nothing wired. |
| F-16 | **fixed (premise corrected twice)** | `agents/competitor_classifier.py` does NOT exist — it was deleted on main in `d64ae29` and guarded by `test_gemini_only_provider.py`; RUN 11 wired `classifier_timeout_ms()` into the one real reader, `agents/classifier.py`. RUN 11b confirms there is exactly ONE reader of `GEMINI_CLASSIFIER_TIMEOUT_MS` and decides explicitly against a second variable (dead config); a test fails if a second classifier module reappears. |
| F-16b | **fixed (new in RUN 11b)** | Blank numeric env var crashed 8 modules at import. `config/env_numbers.py` added (`env_int`/`env_float`/`env_bool`: blank, whitespace, garbage, NaN/inf and below-minimum all mean the documented default — never 0, never a clamp); applied to all 13 import-time reads. 31 new tests, including subprocess imports proving blank and garbage no longer crash. |
| F-31 | **fixed (new in RUN 11b)** | Found by running the suite from a pristine checkout, which the audit had never done. Test stubs `GEMINI_KEY.get_key`; verified with `backend/.env` moved aside (10 passed). Reproduced on pristine `origin/main` first, so the status is pre-existing-and-fixed rather than a regression. |
| F-32 | **fixed (new in RUN 11b)** | `testIgnore: "**/audit/**"` keeps the RUN 10 evidence collectors out of the regression sweep. Verified: `--list` back to 326 tests in 75 files, and the 70 evidence files the failed run had overwritten were restored with `git checkout -- docs/audits/final-check-assets/`. They still run with `--config=e2e/audit/audit.config.mjs`. |
| F-33 | **fixed (new in RUN 11b)** | `expectNoTokenInUrl` now polls for up to 10 s instead of sampling the URL once. 17 passed in isolation, and the full suite passed twice afterwards. |
| F-17 | **fixed** | `GEMINI_VIDEO_FPS` + `WORKER_COMPETITOR_CHECK_HARD_TIMEOUT_SEC` (backend), `WORKER_WAKE_LOCK_FILE` + `DAILY_BUDGET_USD` (frontend). |
| F-18 | **fixed** | One hour: example now 3 (= code); UI/runbook say "01:30 (Sri Lanka time)" from one constant; Vercel cron untouched. |
| F-19 | **fixed** | `ON_DEMAND_WORKER` wins; `NEXT_PUBLIC_ON_DEMAND_WORKER` documented fallback. Behaviour tests. |
| F-20 | **fixed** | `"recovering"` removed from `SCRAPER_ACTIVE_STATUSES` and the preflight query after grep proved no writer; guard test fails if a status with no producer is re-added. |
| F-21 | **fixed** | `waiting` in `ACTIVE_JOB_STATUSES`, label "Recovering", not stalled, not terminal. |
| F-22 | **fixed** | Third queue in `active_work()`/`drain()` and in `buildQueue`/`normalizeQueue`; standby now needs all three empty. |
| F-23 | **fixed** | Full header block; CSP **report-only** with Supabase + Tigris origins; `/auth/confirm` keeps no-referrer. Real-header e2e spec. |
| F-24 | **fixed** | Single presigned-PUT path; multipart branch returns 415 and reads no body; upload object verified (exists + size) before a paid job; KPI import caps `Content-Length` first. |
| F-25 | **fixed** | `requirements-dev.txt` (pymupdf 2.1) + CI step; all 13 report-polish tests now run. Guard test makes a missing parser a FAILURE, not a skip. |
| F-26 | **not present** | The stray file was untracked and is not on this branch; `.gitignore` pattern added so it cannot return. |
| F-27 | **fixed** | `resetFakeSupabaseState()` at setup load; `ensureFakeSupabaseStrict()` probes `/auth/v1/health`, so a leftover provider fails loudly. Proven: two consecutive full runs, both 326 passed. |
| F-28 | **deferred (deliberate)** | 7 real `exhaustive-deps` warnings analysed. The mount-only pattern is intentional and `useCallback` changes function identity, which can re-run poll effects — a behaviour change outside this run's remit. Attempted and reverted; documented below. |
| F-29 | **partial** | Dead icon imports removed in the analyzer (file 9→7 warnings). The remaining ~105 unused vars need per-file judgement; `eslint --fix` resolves none of them. Rule left as a warning. |
| F-30 | **fixed** | Runbook numbers corrected to 0.50/10 (read from the code constants by a test), "local only" replaced with the two real paths + the cron time. |
| stale specs | **fixed** | F6 (precedence), p6 (current copy), p25 (valid URL + real PNG via `makePng`). |

## Gates (real output)

Run 11 (first pass):

```
git diff origin/main --name-only | wc      78 files        no docs/audits change except this table
                                           0 migrations added (only a read-only SELECT changed)
pytest -q                                  1547 passed, 28 skipped (143 s)
  skips now = 26 ffmpeg-missing + 2 opt-in (was 40: the 12 PyMuPDF ones now RUN)
ruff check .                               All checks passed!
npm test                                   958 pass, 0 fail
npm run lint                               0 errors, 115 warnings (was 0/120)
npm run build                              Compiled successfully
npx playwright test (run 1)                326 passed, 0 failed (8.5 min)
npx playwright test (run 2, same process)  326 passed, 0 failed (8.5 min) — identical
npm audit --omit=dev                       0 vulnerabilities
RLS probe (13 schema/RLS tests)             13 passed
```

Run 11b (after the blank-env fix and the F-28 plan):

```
pytest -q (dev folder)                     1578 passed, 28 skipped (118.18 s)
pytest -q (PRISTINE checkout, no .env)     1574 passed, 32 skipped (37.86 s)
  +31 = 15 test_env_numbers.py + 16 test_blank_numeric_env.py, skip count unchanged
  the clean-checkout delta is exactly one skip reason: test_music_detector.py's 4
  tests need ../Test/ALL VIDEOS golden files that live outside the git tree
ruff check . (backend, ruff.toml)          All checks passed!
tests/test_env_example_complete.py         4 passed  (no LLM_PROVIDER/COMMANDCODE added)
tests/test_gemini_only_provider.py
  + test_classifier_timeout.py             18 passed
npm test                                   958 pass, 0 fail        (unchanged)
npm run lint                               0 errors, 115 warnings  (unchanged)
npm run build                              Compiled successfully
npx playwright test (run 1)                326 passed, 0 failed (8.7 min)
npx playwright test (run 2, second process) 326 passed, 0 failed (8.5 min) — identical
```

Numbers that changed vs Run 11: **pytest 1547 → 1578** (new tests). Everything else is
identical (958, 0/115, 326).

### Final gates after merging the remote (PR #91 + main)

The owner merged PR #91 and `main` into this branch on the remote, so every gate was
re-run on the merged tree:

```
pytest -q                                  1578 passed, 28 skipped (132.44 s)
pytest -q (pristine checkout, no .env)     1574 passed, 32 skipped (37.86 s)
ruff check . (backend, ruff.toml)          All checks passed!
npm test                                   958 pass, 0 fail
npm run lint                               0 errors, 115 warnings
npm run build                              Compiled successfully (890 ms)
npx playwright test (run A, 8.5 min)       326 passed, 0 failed
npx playwright test (run B, 10.1 min)      326 passed, 0 failed — identical
git status                                  no tracked file modified by the test runs
```

Every number matches Run 11 exactly. The only numbers that ever moved were pytest
(1547 → 1578, new tests) and, transiently, Playwright (326 → 394 → 326), explained by
F-32 below.

Three real problems surfaced only because these gates were run on the merged tree and
from a clean checkout — none of them existed before the merges, and none would have been
found by re-running the suite the way it had always been run:

- **F-31** a unit test that only passed where a local `.env` existed;
- **F-32** the RUN 10 evidence collectors being swept into the regression suite, which
  rewrote 70 tracked evidence files on every run and failed on a JSON write collision;
- **F-33** a token-leak assertion that sampled the URL once and raced hydration.

### The clean checkout caught a real failure the working folder was hiding — F-31

The first clean checkout failed on `test_model_and_usage_honesty.py::test_transcription_records_usage_before_parsing`:

```
config.api_keys.MissingProviderKeyError: GEMINI_API_KEY_VIDEO is not set.
```

The test mocks `genai.Client` but not the key lookup, and `preprocess/transcribe.py:186`
calls `GEMINI_KEY.get_key()` before it ever touches the client. On the owner's machine a
populated `backend/.env` supplied the key and the test passed; on a pristine checkout it
raised. **Reproduced on pristine `origin/main` (`c6fcc2f`) in a separate worktree**, so it
is pre-existing and not introduced by this branch.

Fixed in `c065932` by stubbing `GEMINI_KEY.get_key`. Verified by moving `backend/.env`
aside entirely: 10 passed. This is the same blind spot as F-25 — the suite had only ever
run where a local secret made it pass.

Note on `ruff check .` from the repository root: it reports 72 errors, all in
`AUDIO/*.ipynb` (not part of the app) plus 4 pre-existing `E402` in
`cosmetics-video-qc/scripts/*_contract_check.py`, which are untouched by this branch and
deliberately import after a `sys.path.insert`. The project gate is ruff against
`cosmetics-video-qc/backend` with `ruff.toml`, which is clean. This discrepancy is
pre-existing and was not introduced here.


## F-04 live-bucket command (owner only, not run)

```bash
cd cosmetics-video-qc/backend
python -m storage.s3 --dry-run     # confirm reports/ is absent, uploads/ present
python -m storage.s3 --configure   # REPLACES the bucket lifecycle configuration
```

`--configure` replaces (S3 has no append). Existing PDFs already expired stay missing;
their History rows now say "This PDF has expired" instead of failing the download.

## F-09 design write-up (not built in this run)

**Problem.** `api/competitors/reports/[reportId]/pdf` shells out to
`python -m export.competitor_report_pdf`; Vercel has no Python, so the route can only
work on a host with the interpreter and the bundled fonts.

**Option A — render in the worker, store, presign (recommended).**
Reuse the analyzer pattern exactly: when `check_run` finishes it already writes the
competitor report row, so add one step that calls `export.competitor_report_pdf`
in-process (no subprocess), uploads to `reports/competitor-<reportId>.pdf` through
`storage.s3`, and stores the key in a new `competitor_reports.pdf_key` column. The route
becomes a presign (same as `reportExport.js`), the UI shows Download when the key exists.
*Cost:* one extra PDF render per check (fpdf2, no AI, ~0.2 s, negligible). *Risk:* needs
one additive migration and a worker release. *Trigger:* automatic at report creation —
no user action, no extra worker wake, because the worker is already running the check.

**Option B — a separate Python function host.** Keep the subprocess and point
`BACKEND_PYTHON` at a small always-on service. Rejected for now: a second host to secure
and pay for, for one button.

**Option C — render in the browser.** Rejected: the report layout, fonts and Sinhala
shaping are already correct in Python, and duplicating them in JS would drift.

## F-28 deferral detail (so the next run can act)

RUN 11b replaced the rough table below with a full plan:
**`cosmetics-video-qc/docs/f28-exhaustive-deps-plan.md`** — all 17 warnings (not 8),
each with its exact file:line, the state it reads, a class (stale closure / memo
identity / intentional mount-only) and the safest fix, plus a 5-step run shape with a
gate per step. No code was changed.

Correction to the earlier table: the analyzer lines are **309** and **409**, not 298 and
394 (the table was written before the F-06/F-12 edits in this same run shifted them).
It also listed only the 8 `useEffect` warnings; the other 9 are `useMemo` identity
warnings in `AdDetailsDialog` (4), `SocialKpi` (2), `GrowthDialog` (1) and
`LeaderboardCard` (2), which cannot show wrong data and should be done last.

The two analyzer warnings were attempted via a "latest closure in a ref" pattern; the
compiled bundle failed with `ReferenceError: Cannot access … before initialization`
(TDZ) and the change was reverted in full. The plan records the correct ordering —
assign the ref **inside an effect declared before** the consuming effect, never during
render. The competitors page attempt was reverted before commit for the same reason
plus scope: converting five state-reading fetchers to `useCallback` touches ~1,000 lines
of dependency graph and is a refactor, not a fix.

## Owner decisions still open

1. **Apply the F-04 lifecycle change** with the command above.
2. **Build F-09 Option A** (additive migration + worker release) or accept the disabled
   button indefinitely.
3. **Merge this branch** — it is not merged and `main` is untouched.
4. **F-29/F-28 cleanup** as a separate, test-per-file run.

## RUN 11b — step 0, tracked-vs-leftover audit of every path the brief named

The brief named six paths as "still present" that are not on this branch. Verified with
`git ls-files --error-unmatch`, `git cat-file -e HEAD:<path>` and an on-disk check:

| path named in the brief | tracked | on disk | verdict |
|---|---|---|---|
| `backend/agents/competitor_classifier.py` | no | no | **deleted on main in `d64ae29`** — "remove Competitor Intel caption classification from the backend"; that commit is an ancestor of `origin/main` |
| `backend/config/llm_provider.py` | no | no | deleted on main in `92a5633` — "remove the Command Code provider and call Gemini directly"; unimportable |
| `backend/agents/openai_compat.py` | no | no | same `92a5633` |
| `scripts/probe_provider.py` | no | no | same `92a5633` |
| `tests/test_openai_compat_provider.py` | no | no | same `92a5633` |
| `tests/test_probe_provider.py` | no | no | same `92a5633` |
| `frontend/src/app/components/StructuredSummary.jsx` | no | no | deleted in RUN 11 (F-11) |

Nothing was re-added, and no `LLM_PROVIDER` / `COMMANDCODE_*` entry was added to
`.env.example` or the docs: documenting them would re-introduce a provider the project
deliberately removed. `tests/test_env_example_complete.py` passes **without** them
(4 passed), and `tests/test_gemini_only_provider.py` passes (18 with the timeout suite).

### Leftovers deleted locally (untracked, never part of the branch)

- `cosmetics-video-qc/C?Users?DEATHSEC?run3-report?b2-deploy.log` — 43 chars, control
  characters where Windows path separators were when the name was stripped. Report only.
- Not deleted, because it is **tracked and intentional**: `.commandcode/taste/taste.md`
  (modified in the working tree, committed separately by the owner).
- Not deleted, because it is an owner export, not a build artifact:
  `command-code-session-00987956.html` (2.5 MB, repo root). Flagged, left in place.

### F-28

See `cosmetics-video-qc/docs/f28-exhaustive-deps-plan.md`. Plan only — no code changed.


