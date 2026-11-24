# RUN 14 — Final Audit #2 (read-only), 2026-11-24

Branch: `audit/final-check-2-2026-11`
Base: **`origin/main` @ `c963701437b3297fa355da8a2d45924bc1a0ac7b`**
Audited from a clean worktree of that commit (`git status --porcelain` empty before the
run; only `docs/audits/**` and `frontend/e2e/audit/**` were added by it).

Product code, migrations, config, workflows and `*.example` files were **not** modified.
No live Supabase, Fly, Vercel, S3/R2, Gemini, Apify or Adyntel call was made.

| | |
|---|---|
| Verdict | **READY WITH P1s** — nothing found withholds a *closed internal* go-live, but four P1s are wrong-data / lost-work / cost-control defects that must ship first |
| Findings | P0 **0** · P1 **4** · P2 **9** · Suspected (not counted) **4** |
| Regressions | **1** (F-08) · **2 weak** (F-06, F-16b) · **2 weak-but-fixed** (F-12, F-23-CSP) · the other 28 verified fixed or confirmed as documented deferrals |
| Gates | pytest **1645 passed / 6 skipped** · npm test **965** · lint **0 errors / 115 warnings** · build **OK (8 Turbopack warnings)** · Playwright **326 passed twice** · `npm audit --omit=dev` **0** · ruff **clean** |
| Not verified | live bucket lifecycle state, which migrations are applied in production, Fly/Vercel env values, production RLS, whether any leaked key was rotated |

---

## 1. Executive summary

The wiring that the earlier runs built is, almost everywhere, real. Every one of the 41
API routes is behind `supabase.auth.getUser()` except the two deliberate public
endpoints; the service-role key cannot reach a browser bundle; the shared verdict and
degraded-stage fixtures are asserted by *both* languages; the job claim is atomic and
refuses a REST fallback; the media-tools guard genuinely fails a broken ffmpeg instead of
skipping; and the whole regression suite passed twice from a clean checkout with no
storage configured.

What is still wrong is concentrated in three places:

1. **A schema/code mismatch introduced by the F-08 fix.** The worker now stores
   `UNAVAILABLE` in `reports.prediction_status`, but the column's CHECK still allows only
   `UNLOCKED`/`LOCKED_MUST_FIX`. The insert is rejected, `write()` raises after three
   attempts, and a **finished analysis is thrown away**. This is the single worst item in
   the run: it converts "prediction failed" into "no report at all".
2. **Two money/durability paths that were never attacked before.** The daily Gemini
   budget is summed from an in-process list, so the on-demand worker's normal
   exit-and-wake cycle resets today's spend to $0 (the cap does not cap). And Settings
   Save after a failed load posts the hard-coded defaults, which the server spreads over
   the stored rules — one click overwrites the real brand rules.
3. **The F-06 rule was applied to three of four history/active fetches.** "Load older"
   has no 401 branch, so an expired session paints the API's auth string on the page.

Everything else is hygiene: a silent transcription failure, a deploy pause shown as a red
incident, a CSP that is report-only with no collector, stale lifecycle prose, a
non-idempotent migration, two unlabelled Settings inputs, four surviving bare numeric env
reads, and miscounted numbers inside the F-28 plan.

### The 10 most important items

| # | Sev | Item |
|---|---|---|
| F2-01 | P1 | `prediction_status` CHECK rejects `UNAVAILABLE` → the insert fails and the finished report is lost |
| F2-02 | P1 | The daily Gemini budget is per-process memory → every on-demand wake resets it |
| F2-03 | P1 | Settings Save after a failed load overwrites the stored rules with defaults |
| F2-04 | P1 | "Load older" has no 401 handling → the auth error is painted instead of signing out |
| F2-05 | P2 | Audio extraction / transcription / loudness failures are logged but never recorded |
| F2-06 | P2 | A deliberate deploy pause renders as a red SYSTEM DEGRADED alert |
| F2-07 | P2 | The report-only CSP has no `report-to`/`report-uri`, so it collects nothing |
| F2-08 | P2 | The P-IMG apply log still says `reports/` expires after 14 days |
| F2-09 | P2 | `migration_014` cannot be re-run (`CREATE TABLE` without `IF NOT EXISTS`) |
| F2-10 | P2 | Two Settings inputs have a visible label with no programmatic association |

---

## 2. Findings

Effort: **S** ≤ half a day, **M** ~1 day, **L** > 1 day.

### P0 — blocks go-live

None. The two things that would be P0 were re-checked and are correct: the service-role
key never reaches a client bundle (`grep` of `.next/static` finds only the empty
placeholder in the Settings form), and every public table is RLS-enabled with
`anon`/`authenticated` revoked (`test_security_migrations.py`, 26 related tests passed).

### P1 — fix before the team depends on it

| ID | Area | Title | Evidence (file:line) | Repro | Disprove check | Effort | Conf |
|---|---|---|---|---|---|---|---|
| F2-01 | Worker / data | **The schema rejects the value F-08 now writes, so the report insert fails and the analysis is lost** | `backend/db/supabase_schema.sql:126-127` (CHECK allows only `UNLOCKED`,`LOCKED_MUST_FIX`); `worker/orchestrator.py:1153` writes `UNAVAILABLE`; `worker/runner.py:475-477` forwards it ("an explicit status always wins"), `:491` puts it in the row, `:504` inserts, `:438-447` raises after 3 attempts | `docs/audits/final-check-2-assets/check_prediction_status_constraint.py` → **exit 1**; `--control` → exit 0 | Grepped every migration for an `ALTER` of the column (none: only `supabase_schema.sql:126-127` mentions it); checked for a sanitiser between the orchestrator and the insert (none); checked whether the insert failure is caught (it is not) | S | H |
| F2-02 | Cost | **The "daily" Gemini cap is per-process memory; the on-demand wake cycle resets it** | `worker/cost_router.py:129-132` (`self.records = []` per instance), `:237-243` (`spend_today` sums that list), `:268-287` (`_persist` is write-only); `worker/runner.py:235` one instance per process, `:1165-1176` gates claims on it; `fly.toml` `WORKER_IDLE_EXIT_SEC=60` | `check_daily_budget_resets.py` → process 1 spends $21 of a $20 cap and blocks, process 2 reports `spent=$0.00 blocked=False`, **exit 1**; `--control` → both blocked, exit 0 | Looked for a DB-backed spend reader (none), a process-wide singleton (none), a separate daily ledger (usage_events is read only by the display route) | M | H |
| F2-03 | Frontend / data loss | **Save after a failed Settings load posts the hard-coded defaults over the stored rules** | `settings/page.jsx:302` keeps `DEFAULT_SETTINGS` on a non-OK load, `:648-652` POSTs the whole object, `:713` shows a banner but does not disable Save; `api/settings/route.js:284-292` spreads each section over disk, `:358-363` upserts | `e2e/audit/evidence.audit.spec.mjs` "a 500 on load still posts the hard-coded defaults" (passes, asserts the captured POST body) with control "a successful load posts the stored custom value" (passes) | Checked whether Save is gated by `settingsLoadError` (no), whether POST merges field-by-field (it merges whole sections), whether the banner blocks interaction (no) | S | H |
| F2-04 | Frontend / auth | **`loadMoreHistory` has no 401 branch, so an expired session paints "Authentication required"** | `analyzer/page.jsx:369-389` (fetch → throw on `!res.ok` → `setHistoryError`), rendered at `:1463-1465`; the sibling `loadHistory` (`:324`) and `loadActiveJobs` (`:347`) both call `handleUnauthorized` | `e2e/audit/evidence.audit.spec.mjs` "a 401 on Load older paints the raw auth text instead" (passes; page stays on `/analyzer`) with control "a 401 on the first history page redirects to `/login`" (passes) | Read every fetch in the file; this is the only one without the helper. Checked whether the mount effect re-runs (it does not) | S | H |

### P2 — polish / hygiene

| ID | Area | Title | Evidence | Repro | Effort | Conf |
|---|---|---|---|---|---|---|
| F2-05 | Worker | Audio extraction, transcription and loudness failures are logged, never recorded | `orchestrator.py:1270-1275`, `:1293-1313` — three bare `except Exception: logger.warning(...)`, stage returns `status: "ok"`, no warning row | `check_silent_transcription.py` → `status 'ok'`, transcript length 0, `warning rows []`, exit 1 | S | H |
| F2-06 | Frontend | A deliberate deploy pause looks like a failing worker | `healthContract.js:132` returns `degraded`/`deployment_paused`; `SystemStatusBadge.jsx:8,15-20` maps every `degraded` to red `SYSTEM DEGRADED` | `e2e/audit/deploypause.audit.spec.mjs`: control (real streak) passes; pause case passes and asserts no "paused/deploying" text anywhere | S | H |
| F2-07 | Security | The report-only CSP has no collector, so it is not accumulating evidence | `next.config.mjs:18-38` (no `report-to`/`report-uri`); no report route exists | `e2e/audit/headers.audit.spec.mjs` asserts all eight headers on the real response **and** that the CSP has no report endpoint; control proves middleware still overrides `Referrer-Policy` on `/auth/confirm` | S | H |
| F2-08 | Docs | The apply log still describes the pre-F-04 five-rule lifecycle | `docs/ops/p-img-apply-log.md:21-24` lists `reports/`; `storage/s3.py:49-54` excludes it; `competitors/preview_cache.py:493-496` repeats the stale list | `python -m storage.s3 --dry-run` printed four rules, no `reports/` | S | H |
| F2-09 | Worker / DB | `migration_014` cannot be re-run | `migration_014_presenter_idempotency.sql:3` bare `CREATE TABLE`; `docs/db-migrations.md:4` states the additive/idempotent rule | static reading only (no database) | S | H |
| F2-10 | Frontend / a11y | Two Settings inputs have a visible `<label>` with no `htmlFor` and no wrapper | `settings/page.jsx` brand CTA/disclaimer blocks; sweep found exactly 2 unlabelled controls on /settings, 0 on the other pages, at all four viewports | `screens.audit.spec.mjs` facts (`unlabelledDetails` = two `input[type=text]` with no id/testid) | S | H |
| F2-11 | Config | Four bare `int()`/`float()` env reads survive; one crashes the import | `config/competitor_check.py:36-39` (imported by the worker), `competitors/scheduler.py:18-19`, `worker/runner.py:1241` | static reading only; `tests/test_blank_numeric_env.py` covers 8 other variables and none of these | S | H |
| F2-12 | Frontend / a11y | A healthy page has no live region | sweep: `liveRegions=0` on all four pages at all viewports (error panels do carry `role=alert`, which the existing specs assert) | `screens.audit.spec.mjs` facts | S | H |
| F2-13 | Docs | The F-28 plan miscounts its own inventory | `f28-exhaustive-deps-plan.md:4` says "6 files" while its own sections name 7 (`analyzer/page.jsx`, `competitors/page.jsx`, `PostLinkingPanel.jsx`, `AdDetailsDialog.jsx`, `SocialKpi.jsx`, `GrowthDialog.jsx`, `LeaderboardCard.jsx`); `:77` says 105 residual warnings (115 − 17 = 98) | `npm run lint` → 115 warnings, 17 of them exhaustive-deps across those 7 files | S | M |

---

## 3. Suspected (not counted)

| ID | Conf | Item | Why it is not counted |
|---|---|---|---|
| S-01 | L | Dashboard "QC PASS RATE" counts a degraded report as a pass (`api/dashboard/route.js:37-44`, `passCount` = `verdict='READY'`) | The sub-copy says "Reports with a PASS verdict" and the metric is honestly labelled; I could not build a controlled repro without a database |
| S-02 | L | A History row shows no marker for an expired PDF (`historyList.js` `hasPdf` = key presence) | The click path answers 409 with the honest sentence (`pdfExpiry.test.mjs`); only the row badge is optimistic |
| S-03 | L | A report whose only issue is STRATEGIC stores `READY` and prints "Passed" (`runner.py:465-470` vs `judge.py` counting STRATEGIC) | Strategic findings are deliberately filtered on both surfaces; I did not prove the stored column and the JSON verdict diverge in a real run |
| S-04 | L | `competitor_check_runs.status` allows `refused` with no writer (`supabase_schema.sql:1111`) | Schema-only, no reader; same class as F-20 but inert |

**Withdrawn after testing (recorded so the next run does not re-raise them):**

- *"A missing quality measurement still reads as Passed."* **Not reachable.** The quality
  thread's failure marks `sustained_soft`/`stutter` as `unavailable` inside `qc_checks`
  itself, so the report carries a checks map and both surfaces say "Incomplete review".
  Proved with `check_quality_gap_reachable.py` (stage output) and
  `check_quality_gap_verdict.py` (PDF label + working control).
- *"The JSON prediction test does not read the shared Python vectors."* **Wrong.** The JS
  test file a `whatIfEngine.test.mjs:31-32` reads `shared/test_vectors/what_if_vectors.json`
  and `:118-140` asserts p25/p50/p75 and confidence against `baseline_case`. Parity is
  pinned on both sides.

---

## 4. Regression table for F-01..F-33 (Part A)

| ID | Status | Evidence and the test that covers it |
|---|---|---|
| F-01 | **Fixed and verified** | `settings/page.jsx:130-182` merge over complete defaults; banner `:713`. `e2e/settings-partial-f01.spec.mjs` (7 cases), `tests/settingsMerge.test.mjs`, plus my audit control. *The load path is solid; the save path regressed — see F2-03.* |
| F-02 | **Fixed and verified** | `orchestrator.py:1093-1103` (`qc_checks_failure`), `:1123-1137` (`intelligence_failure`), `:1174-1183` (reporting fails the job). `tests/test_stage_failure_honesty.py`. |
| F-03 | **Fixed and verified** | `reportExport.js:19-25` fixed sentences + requestId; no route interpolates `err.message` into a body. `tests/reportPdf.test.mjs`. |
| F-04 | **Fixed (code); live bucket not touched** | `storage/s3.py:54` excludes `reports/`; `reportExport.js:84` HEADs before signing and answers 409 `expired`. `tests/pdfExpiry.test.mjs`; dry-run printed 4 rules. **Deferral confirmed — docs are now stale (F2-08).** |
| F-05 | **Not a bug (verified)** | `e2e/f05-report-open-failure.spec.mjs` passed in both runs. |
| F-06 | **Fixed but weak** | `sessionFetch.js` + `handleUnauthorized` on 4 pages; **`loadMoreHistory` is not wired** (`analyzer/page.jsx:369-389`) → F2-04. `tests/sessionFetch.test.mjs`, `e2e/session-expiry-f06.spec.mjs`, my audit control. |
| F-07 | **Fixed and verified** | `competitors/page.jsx:901,973`; the two previously-red specs pass. |
| F-08 | **Regressed** | Intent correct (`orchestrator.py:1153`), but `reports.prediction_status` still CHECKs only `UNLOCKED`/`LOCKED_MUST_FIX` → **F2-01**. `tests/test_prediction_status_honesty.py` passes because it never reaches the insert. |
| F-09 | **Mitigated (deferral holds)** | `competitorReportPdf.js` predicate = `!env.VERCEL`, shared by route, payload and detail page. Unchanged. |
| F-10 | **Fixed and verified** | `src/lib/constantTime.js` used by `competitorSchedule.js`; `adminAuth.js:18-23` uses sha256 + `timingSafeEqual`. |
| F-11 | **Fixed (deleted)** | Component absent from `src` and from git; `e2e/part-c-report-p39.spec.mjs` passes. |
| F-12 | **Fixed but weak** | Error/notice panels carry `role=alert`/`role=status`; a healthy page has **0** live regions (F2-12). |
| F-13 | **Fixed and verified** | `analyzer/page.jsx:127,579-580,1246` render the server's `maxUploadMb`. |
| F-14 | **Documented (deferral holds)** | `docs/db-migrations.md` lists the unreferenced tables. |
| F-15 | **Verified + pinned** | Read-only labels; `e2e/settings-p19.spec.mjs` passes. |
| F-16 | **Fixed and verified** | One reader of `GEMINI_CLASSIFIER_TIMEOUT_MS`; `tests/test_gemini_only_provider.py` + `test_classifier_timeout.py` passed. |
| F-16b | **Fixed but weak** | `config/env_numbers.py` covers 13 reads; **4 bare reads remain** (F2-11). `tests/test_env_numbers.py` + `test_blank_numeric_env.py` (8 variables). |
| F-17 | **Fixed and verified** | All four names documented; `tests/test_env_example_complete.py` passed. |
| F-18 | **Fixed and verified** | Example hour 3 = code; cron documented as 01:30 Sri Lanka. |
| F-19 | **Fixed and verified** | `ON_DEMAND_WAKE` wins; legacy fallbacks documented. |
| F-20 | **Fixed and verified** | `deploy_gate.py:18` = `("running",)`; `tests/test_scraper_active_statuses.py` passed. |
| F-21 | **Fixed and verified** | `activeJobs.js:10-11`; `tests/activeJobs.test.mjs`. |
| F-22 | **Fixed and verified** | `deploy_gate.py:22,59-65`; `healthService.js:37-43,96-99`. |
| F-23 | **Fixed and verified (CSP half is weak)** | All eight headers present on the real response; `/auth/confirm` overrides `Referrer-Policy` (my spec, with control). The CSP collects nothing (F2-07). |
| F-24 | **Fixed and verified** | `analyze/route.js:113-127` answers 415 and reads no body; KPI import caps `Content-Length` first. |
| F-25 | **Fixed and verified** | `requirements-dev.txt` + CI step; no PyMuPDF skips in the full run; all 13 report-polish tests ran. |
| F-26 | **Not present (deferral holds)** | Clean checkout; no stray log. |
| F-27 | **Fixed and verified** | `ensureFakeSupabaseStrict` probe; two consecutive full runs, 326 each. |
| F-28 | **Deferred (confirmed)** | 17 exhaustive-deps warnings remain; plan exists. *Its own counts are wrong (F2-13).* |
| F-29 | **Partial (confirmed)** | ~105 unused-var warnings; rule still `warn`. |
| F-30 | **Fixed and verified** | Runbook 0.50/10 match the code; `tests/test_runbook_matches_code.py` passed. |
| F-31 | **Fixed and verified** | Full suite passed from the clean worktree with no `.env`. |
| F-32 | **Fixed and verified** | `playwright.config.mjs:52` `testIgnore: "**/audit/**"`; the default run collected exactly 326. |
| F-33 | **Fixed and verified** | `auth-invite-reset-r9.spec.mjs:108` polls; the suite passed twice. |

---

## 5. Verified OK (what was actually checked and found correct)

| Area | What was verified | Evidence |
|---|---|---|
| Auth coverage | All 41 API routes enumerated; every one requires a session except `/api/health` (allow-listed payload) and `/api/cron/competitor-scan` (shared secret, constant-time, fails closed) | `routes.json`; `supabaseAuthMiddleware.js:8-30` exact-path list |
| Service-role boundary | The key is read only in `src/lib/supabaseServer.js:11`; a text search of `.next/static` finds only the empty placeholder in the Settings form's key list — no value, and no `NEXT_PUBLIC_` secret anywhere | `.next` scan after `npm run build` |
| RLS and grants | Every public table is RLS-enabled and `anon`/`authenticated` revoked, with a probe that raises if the revoke did not take | `test_security_migrations.py` + `test_scraper_active_statuses.py` + env/provider suites: **26 passed** |
| Upload path | Single presigned-PUT path; multipart answers 415 without reading a body; the object is re-HEADed (exists + size) before a paid job; key must start `uploads/<uuid>/` and contain no traversal | `api/analyze/route.js:83-96,113-127,152-158` |
| Error-body contract | No route returns a stack or a raw PostgREST/S3 message. 34 of 41 route files import `internalError()`; the rest hand-roll a fixed `"Internal server error"` + requestId. The one place that echoes a message (`kpi/import`) repeats only its own validation strings | route inventory; `apiError.js:9-16`; `git grep -l internalError` = 34 |
| XSS / PDF injection | Markdown is escaped before any tag is produced; the PDF draws strings through `cell`/`multi_cell`; the competitor PDF whitespace-filters non-Latin ad text | `forecastNarrative.js:58-70`, `export_pdf.py` draw helpers |
| Open redirects | One `safeNextPath` (plus a duplicated guard in `sessionFetch.js`); `/auth/confirm` reads no redirect target at all | `supabaseAuthMiddleware.js:45-54`, `sessionFetch.js:17-27` |
| Path traversal | Both key builders strip everything outside `[A-Za-z0-9._-]`; Python refuses `.`/`..` segments | `s3Server.js:68-74`, `storage/s3.py:122-129` |
| Verdict parity | One shared case file asserted on both surfaces | `shared/verdict_cases.json`, `test_verdict_parity.py`, `verdictParity.test.mjs` |
| Degraded-stage parity | One shared file, five stages, both languages | `shared/degraded_cases.json`, `degradedParity.test.mjs`, `test_export_pdf.py` |
| Prediction parity | The JS test reads the shared Python vectors and asserts p25/p50/p75/confidence | `whatIfEngine.test.mjs:31-32,118-140` |
| Stage-failure honesty | `qc_checks`, `intelligence` and `reporting` are all fail-closed; a failed prediction is `UNAVAILABLE` (but see F2-01) | `orchestrator.py:1083-1183` |
| Atomic claim | `FOR UPDATE SKIP LOCKED` + guarded `UPDATE`; a failed RPC refuses the REST fallback | `migration_015:20-39`, `job_claim.py:137-139` |
| Idempotency on re-run | Artifacts are deleted before a reclaimed attempt (findings/reports/stages/prediction_runs), and cleanup runs in `finally` while this worker still owns the row | `cleanup.py:12-17`, `runner.py:640,985-991` |
| Idle exit and standby | A clean exit writes `clean_exit` and health answers 200 standby, so a monitor does not read a deliberate stop as an outage | `runner.py:340-356`, `healthContract.js:187-190` |
| Media tools | `<binary> -version` decides, not path existence; with `CI=true` a broken install **fails** instead of skipping | `media_tools.py`, `tests/media_tools_guard.py`; ffmpeg/ffprobe `-version` both exit 0 here |
| e2e storage guard | `assertNoLiveStorage` refuses a real `S3_BUCKET`; every `S3_*` name is passed as a present-but-empty string so `@next/env` cannot fill it from `.env.local` | `e2eEnv.mjs`, `playwright.config.mjs:21-22,89-96`, `tests/e2eEnv.test.mjs` |
| Forced-state robustness | 20 page-states (4 pages × 5 states), each at 4 viewports: no blank page, no crash, **0** raw internals in any body, 0 horizontal overflow, 0 images without alt | `sweep.json`, `states-*.json` |
| 401 behaviour (three of four paths) | Dashboard, Settings, history page 1 and the active list all redirect to `/login?next=…` and stop polling | `e2e/session-expiry-f06.spec.mjs`, my audit control |
| Secrets and repo hygiene | No `.env*` tracked (only `.example`); the only key-shaped-string hit is the audit report's own detector text; 4 tracked files >1 MB, all media/PDF evidence; LF endings in both workflows, the deploy script, `fly.toml` and `pytest.ini` | `git ls-files`, `git grep -E`, byte-level CRLF count |
| Dependencies | `npm audit --omit=dev` → 0 vulnerabilities; no `@supabase/auth-helpers-*` remains; `supabase-py 2.31.0` | `npm audit` |

---

## 6. Could not verify (needs the owner)

| # | What | Exactly where to look |
|---|---|---|
| 1 | **Whether production has the `UNAVAILABLE` value** — F2-01's blast radius depends on it. If the column has a narrower CHECK in the deployed database, a prediction failure loses the report today | Supabase → SQL editor: `select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.reports'::regclass and contype = 'c';` Look for the `prediction_status` CHECK list |
| 2 | **Which migrations are applied in production** (unknowable from the repo; the ledger table records intent, not state) | `select * from public.applied_migrations order by version;` and compare with `backend/db/migration_*.sql` |
| 3 | **The live bucket lifecycle rule set** (F-04 deferral). `--configure` was **not** run | `python -m storage.s3 --dry-run` shows the plan; `get_bucket_lifecycle_configuration` shows what is live |
| 4 | **Fly and Vercel environment values** — in particular `DAILY_BUDGET_USD` (Vercel) versus `rules.json dailySpendCap=20` (backend), `WORKER_IDLE_EXIT_SEC`, `CRON_SECRET`, `ADMIN_OVERRIDE_KEY`, and whether `ON_DEMAND_WAKE=fly` | Vercel → Settings → Environment Variables; `fly secrets list --app cosmetics-media-worker` (names only) |
| 5 | **Production RLS state** — the repo proves the migrations *intend* a lockdown, not that it is applied | Run `migration_007`'s `$verify$` block, or `select relname, relrowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r';` |
| 6 | **Whether any leaked key was ever rotated** (no leaked value was found in this run or the last one) | Provider consoles: Gemini, Apify, Adyntel, the S3 key pair, Supabase service-role |
| 7 | **Real Gemini spend for the last 30 days** — this is what F2-02 makes unenforceable, so the actual number matters | Google AI Studio usage, compared with `usage_events` |
| 8 | **Whether the Vercel cron is firing** | Vercel → Cron Jobs + Logs for `/api/cron/competitor-scan` |
| 9 | **`pymupdf==2.1` availability on the CI toolchain** — CI installs it and the PDF tests ran here, but I could not confirm the published version line offline | `pip index versions pymupdf` on a networked machine |

---

## 7. Proposed fix plan (runs of ≤ 8 related items)

**Run A — "never lose a finished report" (do this first; it is the only finding that
destroys work).** F2-01. One additive migration:
`ALTER TABLE public.reports DROP CONSTRAINT IF EXISTS reports_prediction_status_check;`
then re-add it with `UNAVAILABLE` included, and update `supabase_schema.sql:126-127` to
match. Add the missing guard test: build the real `report_row` from a failed-prediction
artifact and assert every value is inside the CHECK list (the existing honesty test stops
one layer too early). Effort S. **Ship before anyone relies on a failed-prediction job.**

**Run B — "the cap must cap, and Save must not destroy" (two P1s, different owners).**
F2-02 (sum `usage_events` for the day instead of `self.records`, with the in-memory list
kept as a fast path; a test that a fresh `CostRouter` sees the persisted total) and
F2-03 (send only the sections the operator actually edited, or refuse to save while
`settingsLoadError` is set and say why). Effort M.

**Run C — "the last 401 and the honest STATUS".** F2-04 (wire `loadUnauthorized` into
`loadMoreHistory`), F2-05 (append a `transcription_unavailable` warning — non-degrading,
`qc_checks` already refuses to claim a pass), F2-06 (give `deployment_paused` its own
badge state, grey "PAUSED FOR DEPLOY", sharing the existing `standby` theme). Effort S.

**Run D — "config and docs truth".** F2-07 (add `report-to` plus a tiny
`/api/csp-report` that logs and never stores, or drop the Report-Only header and record
the decision), F2-08, F2-13, F2-11 (route the four remaining reads through
`env_numbers.py` and extend `test_blank_numeric_env.py` to them), F2-09 (`IF NOT EXISTS`
plus a `_down.sql`). Effort S.

**Run E — "a11y polish".** F2-10 (`htmlFor`/`id` on the two brand inputs), F2-12 (one
`aria-live="polite"` status line per page, updated by the same state that already drives
the notices). Effort S.

---

## 8. Appendices

### 8.1 Gates (real output, clean worktree at `c963701`)

```
ffmpeg -version                              exit 0   (C:\ffmpeg\bin\ffmpeg.exe)
ffprobe -version                             exit 0
ruff check .                                 All checks passed!        (cosmetics-video-qc/backend)
pytest -q -rs (CI=true, dummy service env)   1645 passed, 6 skipped in 372.11s
  SKIPPED [1] test_supabase_integration.py:10   requires --run-supabase-integration and a disposable project
  SKIPPED [4] test_music_detector.py:169        YAMNet needs tensorflow_hub; skip when it is not installed
  SKIPPED [1] test_postgres_release_migrations.py:12  requires disposable TEST_POSTGRES_DSN
npm test                                     965 pass, 0 fail
npm run lint                                 0 errors, 115 warnings
npm run build                                Compiled successfully in 3.8s; 8 Turbopack dynamic-filesystem warnings; middleware->proxy deprecation
npm run e2e (run A, ports clear)             326 passed (8.8m)
npm run e2e (run B, immediately after)       326 passed (9.1m)   identical set
npm audit --omit=dev                         found 0 vulnerabilities
RLS/security/config probe                    26 passed (security_migrations, scraper_active_statuses, env_example_complete, gemini_only_provider)
audit specs (own config, port 3101)          15 passed  (evidence 4 incl. 2 controls, screens 9, headers 2)
audit specs re-run for deploypause/headers    6 passed  (2 + 1 control each)
```

**Comparison with the last known good (RUN 11b/13): owner 1649 passed / 2 skipped,
npm test 965, lint 0/115, Playwright 326 ×2.**

| Gate | Baseline | This run | Explanation |
|---|---|---|---|
| pytest passed | 1649 | **1645** | The owner's machine has `tensorflow_hub` installed, so its 4 YAMNet golden-audio tests run. Here they skip (`test_music_detector.py:169`, "YAMNet needs tensorflow_hub"), which accounts for exactly 4 fewer passes and 4 more skips. No test was removed. |
| pytest skipped | 2 | **6** | Those same 4, plus the 2 opt-in integration suites that were already skipped in the baseline. Justified individually below. |
| npm test | 965 | **965** | identical |
| lint | 0/115 | **0/115** | identical |
| build | OK, 8 warnings | **OK, 8 warnings** | identical |
| Playwright | 326 ×2 | **326 ×2** | identical count, run twice back to back on cleared ports |

One environment note, recorded because it cost time and is not a product result: the first
pytest attempt died with `OSError: [Errno 28] No space left on device` because `%TEMP%` on
`C:` had 1.6 GB of previous pytest directories and ~1.2 GB free. After clearing them and
pointing `TEMP`/`TMP` at `E:`, the suite passed. The `ENOSPC` run produced 26 failed /
1609 passed / 10 errors; **none of it was a product failure** and none of those failures
reproduced.

### 8.2 Skipped tests — full list with justification

| Skip | Count | Justified? |
|---|---|---|
| `test_supabase_integration.py` | 1 | Yes — needs a disposable Supabase project and an explicit flag; a live call is forbidden in this run |
| `test_music_detector.py` (YAMNet) | 4 | Environment only. `tensorflow_hub` is not installed in this interpreter; the golden files ARE present (`Test/ALL VIDEOS`, 23 files). `tests/media_tools_guard.py` turns this into a failure when `CI=true` **and** the module is importable; here the import guard fires first |
| `test_postgres_release_migrations.py` | 1 | Yes — needs `TEST_POSTGRES_DSN`; no database in this run |

No ffmpeg and no PyMuPDF skip occurred: the media suites ran (ffmpeg on PATH) and all 13
`test_report_polish.py` tests ran (PyMuPDF is installed).

### 8.3 Polling inventory per open tab

| Source | Interval | Endpoint | Hidden-tab behaviour | Req/min |
|---|---|---|---|---|
| `SystemStatusBadge` (every page) | 4 s | `/api/health/detail` | keeps polling | 15 |
| Dashboard | 8 s | `/api/dashboard` | **keeps polling** | 7.5 |
| Analyzer job watch | 2 s | `/api/analyze/[id]/status` | keeps polling | 30 |
| Analyzer active list | 5 s | `/api/analyze/active` | pauses | 12 |
| Competitors feed | 4 s running / 12 s idle | `/api/competitors` or `/ads` | pauses | 15 / 5 |
| Competitor check dialog | 3 s | `/api/competitors/check/[id]` | keeps polling | 20 while open |
| Settings countdown | 1 s | none | local only | 0 |

Per idle tab: Dashboard **22.5**, Analyzer **27**, Competitors **20**, Settings **15**
req/min. The 4 s health poll is the single largest contributor and does not pause when the
tab is hidden.

### 8.4 Worker economics (re-verified)

`shared-cpu-2x` / 4 GB, `WORKER_IDLE_EXIT_SEC=60`, `restart.policy=never`, no services.
Woken by one `POST /v1/apps/…/start` (2 attempts, 3 s timeout) or a local detached spawn;
wake attempts are capped at 3 per queued row with 30 s spacing and deleted once the row
leaves `queued`. Job hard deadline 1800 s (SIGKILL), scraper 3600 s, reclaim after 2100 s.
Gemini per-job caps: OCR $0.50, AI finders $0.30. Apify: two tokens per workload with
failover on 401/402/403/429; the only credit-driven stop is the ingest loop. Adyntel: 20
credits per check. Profile capture: 3 brands in parallel, $0.25 budget per check — but the
**number of brands in one run is not capped server-side** (the UI always sends
`confirmLargeRun: true`), so a large selection is a large spend.

### 8.5 Test health

75 spec files / 326 Playwright tests, twice, identical. 965 frontend unit tests. 1645
backend tests. No order-dependent failure was observed. The two full e2e runs used cleared
ports 54321 and 3100 both times (the runner asserted this before starting). Audit specs
live in `frontend/e2e/audit/` with their own config and are excluded from the default run.

### 8.6 Where the evidence lives

- `docs/audits/final-check-2-assets/findings.json` — every finding with repro and disprove note
- `docs/audits/final-check-2-assets/regression.json` — F-01..F-33
- `docs/audits/final-check-2-assets/sweep.json`, `state-matrix.json` — layout, a11y and forced states
- `docs/audits/final-check-2-assets/env-vars.json`, `routes.json` — the two truth tables
- `docs/audits/final-check-2-assets/screens/` — 104 screenshots (index in `screens/index.md`)
- `docs/audits/final-check-2-assets/headers.json` — the real response headers
- `docs/audits/final-check-2-assets/check_*.py` — the four runnable probes, each with a control
- `frontend/e2e/audit/*.audit.spec.mjs` + `playwright.audit.config.mjs` — the specs
