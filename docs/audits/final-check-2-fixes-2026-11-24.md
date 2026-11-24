# RUN 15 — Fixes for Final Audit #2, 2026-11-24

Branch: **`fix/final-check-2`**, based on `origin/main` @
`c963701437b3297fa355da8a2d45924bc1a0ac7b`.
Not merged. No migration was applied to any database. No live service was called.

| | |
|---|---|
| Verdict | **All 13 counted findings fixed (F2-01 … F2-13).** Nothing is left open. Three items touch an *applied* migration or a stored contract and need an owner decision before deploy — see §6. |
| Findings fixed | P1 **4** / P2 **9** |
| Suspected items | 4 — all recorded, **no code change** (reasons in §7) |
| Gates | pytest **1709 passed / 6 skipped** · npm test **968** · lint **0 / 115** · build **OK, 8 warnings** · Playwright **356 ×2** · npm audit **0** · RLS probe **26** · all four required audit probes **exit 0** |
| Tree | clean at `8919070`; only `docs/audits/**`, `frontend/e2e/**` and the fixed product files changed |

## 1. What changed, per finding

Every row has a test that was run against the pre-fix file and failed, then against the
fixed file and passed. "Red" is the measured failure count, not a claim.

| ID | Sev | Fix commit | Files changed | Test added | Red → Green |
|---|---|---|---|---|---|
| F2-01 | P1 | `e2311f7` | `backend/db/migration_031_prediction_status_unavailable.sql` (**new**), `…_down.sql` (**new**), `backend/db/supabase_schema.sql:127` | `backend/tests/test_prediction_status_constraint.py` (6) | probe exit **1 → 0**; new test **5 failed / 1 passed → 6 passed** |
| F2-02 | P1 | `2e99e1a` | `backend/worker/cost_router.py` | `backend/tests/test_daily_budget_ledger.py` (11) | probe exit **1 → 0** (control 0 both); tests **7 failed / 4 passed → 11 passed** |
| F2-03 | P1 | `2e99e1a` | `frontend/src/app/settings/page.jsx` | `frontend/e2e/settings-save-guard-f203.spec.mjs` (4) | **2 failed / 2 controls passed → 6 passed** |
| F2-04 | P1 | `650f9e9` | `frontend/src/app/analyzer/page.jsx` | `frontend/e2e/analyzer-history-401-f204.spec.mjs` (3) | **1 failed / 2 controls passed → 5 passed** |
| F2-05 | P2 | `650f9e9` | `backend/worker/orchestrator.py` | `backend/tests/test_speech_stage_warnings.py` (9) | probe exit **1 → 0**; tests **4 failed / 5 passed → 9 passed** |
| F2-06 | P2 | `650f9e9` | `frontend/src/lib/healthContract.js`, `frontend/src/app/components/SystemStatusBadge.jsx` | `frontend/e2e/deploy-pause-f206.spec.mjs` (3), + 3 cases in `frontend/tests/healthContract.test.mjs` | spec **2 failed / control passed → 5 passed**; unit **2 failed / 31 passed → 33 passed** |
| F2-07 | P2 | `a826c30` | `frontend/next.config.mjs`, `frontend/src/app/api/csp-report/route.js` (**new**), `frontend/src/lib/supabaseAuthMiddleware.js` | `frontend/e2e/csp-report-f207.spec.mjs` (5) | **4 failed / control passed → 7 passed** |
| F2-08 | P2 | `a826c30` | `docs/ops/p-img-apply-log.md`, `backend/competitors/preview_cache.py` | `backend/tests/test_lifecycle_docs.py` (3) | **2 failed / 1 passed → 3 passed** |
| F2-09 | P2 | `e2311f7` | `backend/db/migration_014_presenter_idempotency.sql:3` | `backend/tests/test_migration_idempotency.py` (20) | **2 failed / 18 passed → 20 passed** |
| F2-10 | P2 | `ede9cea` | `frontend/src/app/settings/page.jsx` | `frontend/e2e/settings-labels-f210.spec.mjs` (7) | **4 failed / 5 passed → 9 passed** |
| F2-11 | P2 | `a826c30` | `backend/config/competitor_check.py`, `backend/competitors/scheduler.py`, `backend/worker/runner.py` | `backend/tests/test_blank_numeric_env.py` (+12 cases) | **8 failed / 16 passed → 27 passed**; CLI probe **3 failed → 3 passed** |
| F2-12 | P2 | `650f9e9` | `frontend/src/app/components/PageStatus.jsx` (**new**), all four pages | `frontend/e2e/page-status-f212.spec.mjs` (8) | **8 failed → 10 passed** (incl. setup) |
| F2-13 | P2 | `a826c30` | `docs/f28-exhaustive-deps-plan.md` | `backend/tests/test_f28_plan_numbers.py` (4) | **3 failed / 1 passed → 4 passed** |

Bookkeeping that followed the fixes: `8919070` (reviewed-migrations ledger, three
contract tests, one spec-stability fix, four mojibaked characters). `3868470` imports
the RUN 14 audit report, probes and evidence specs as the repro harness.

### Detail worth knowing

- **F2-01 named the migration 031, not 022.** 022 is `social_kpi`; the highest file is
  030, so 031 is next. `test_migrate_reviewed` pins that ("expected 032 to be next"
  after this run). The constraint is the auto-named `reports_prediction_status_check`,
  matching the convention `migration_004`/`migration_019` already rely on. The down
  migration rewrites existing `UNAVAILABLE` rows to `LOCKED_MUST_FIX` before narrowing
  (the honest "no forecast" state) rather than deleting reports.
- **F2-02:** `spend_today()` = `max(persisted usage_events today, in-process records)`.
  `max()` because a row can be in both ledgers; a sum would double-count. The read is
  one aggregate SELECT cached for `LEDGER_TTL_SEC = 30 s`; the claim gate is the only
  production caller and runs once per poll (~3 s), so **no per-LLM-call path gained a
  read**. A failed read logs a warning and falls back to memory — a ledger problem never
  blocks the worker. `persist=False` routers (tests, cost previews) stay memory-only.
- **F2-03:** a *hard* failure (non-OK, unparseable body, or no response at all) now sets
  `settingsLoadFailed`, which disables Save, guards `handleSave`, removes the "saving
  still works" wording, and offers Retry. The **partial-shape** case is unchanged on
  purpose: defaults fill only the fields the server omitted, the banner lists them, and
  saving is allowed — the operator can see exactly what will be written.
- **F2-05:** three new warning types (`audio_extraction_failed`,
  `transcription_failed`, `loudness_unavailable`) are **non-degrading by construction**:
  the names end in `_failed`/`_unavailable`, so `_is_degrading_warning` (which keys on
  `*_failure` / `*_invalid_shape` / four explicit types) ignores them. Verdict,
  must-fix count and stage status are unchanged; a test pins that.
- **F2-06:** the API keeps `200`/`degraded`/`deployment_paused` exactly as before; only
  the display state gained `paused` (grey, "PAUSED FOR DEPLOY"). A paused system with a
  stale heartbeat still reads `problem` — the badge override only applies when the
  computed state is `degraded` *because of* the pause.
- **F2-07 auth scope:** `/api/csp-report` is on the middleware's **exact** public-path
  list (never a prefix). Browsers POST CSP reports without cookies, so it must be
  anonymous. It stores nothing, echoes nothing, accepts POST only, caps the body at
  10 KB, and writes one log line — an anonymous caller gains log noise, nothing else.
  The policy is still **Report-Only**. `report-uri` and `report-to` +
  `Reporting-Endpoints` are both present.
- **F2-10:** the audit's "2 unlabelled" was a floor. 20 field labels got `htmlFor` + a
  stable id; **6** `<label>` elements that were section headings with no control became
  `<div role="heading" aria-level="3">`. The remaining unnamed controls the new spec
  found (14 APIFY slot inputs, 2 cost number inputs, the admin unlock field) got
  `aria-label`. `/competitors` and `/analyzer` were surveyed: **zero** unnamed controls,
  so no scope expansion was needed.

## 2. Final gates (real output, final commit `8919070`, clean tree)

```
ffmpeg -version / ffprobe -version            exit 0 (C:\ffmpeg\bin)
ruff check .                                  All checks passed!
pytest -q -rs                                 1709 passed, 6 skipped in 450.37s
   SKIPPED [1] test_supabase_integration.py:10   requires --run-supabase-integration and a disposable project
   SKIPPED [4] test_music_detector.py:148        golden audio files (../Test/ALL VIDEOS) are not available
   SKIPPED [1] test_postgres_release_migrations.py:12  requires disposable TEST_POSTGRES_DSN
npm test                                      968 pass, 0 fail
npm run lint                                  0 errors, 115 warnings
npm run build                                 Compiled successfully in 4.4s; 8 Turbopack dynamic-filesystem warnings; middleware->proxy deprecation
npm run e2e (run A)                           356 passed (9.6m)
npm run e2e (run B, immediately after)        356 passed (9.6m)  identical
npm audit --omit=dev                          found 0 vulnerabilities
RLS + config probe                            26 passed
audit probes                                  check_prediction_status_constraint 0 / control 0
                                              check_daily_budget_resets          0 / control 0
                                              check_silent_transcription         0
                                              check_quality_gap_reachable        0 (proves the withdrawn path is unreachable)
git status --porcelain                        empty
```

### Differences from the RUN 15 baseline, all explained

| Gate | Baseline | Now | Why |
|---|---|---|---|
| pytest passed | 1645 | **1709** | +64 tests, all added by this run (6 + 20 + 11 + 9 + 3 + 4 + 11). No existing test was deleted. |
| pytest skipped | 6 | **6** | unchanged: 4 YAMNet (no `tensorflow_hub` in this interpreter) + 2 opt-in integration suites |
| npm test | 965 | **968** | +3 health-contract cases for F2-06 |
| lint warnings | 115 | **115** | Run E added none; two `catch (_)` bindings introduced by F2-03 were switched to optional catch bindings to stay level |
| build warnings | 8 | **8** | unchanged |
| Playwright | 326 | **356** | +30 specs: 4 + 3 + 3 + 8 + 5 + 7. Both runs identical. |

One flake was found and fixed rather than papered over: the dashboard poll-stability test
snapshotted the status while the first `/api/dashboard` call was still in flight under
full-suite load, so it saw the legitimate `Loading → Ready` transition. It now waits for
a stable text first (`8919070`).

## 3. Decisions

| Decision | Choice | Reason |
|---|---|---|
| F2-02 counting | `max(persisted_today, memory_today)` | A row can exist in both ledgers; `max` counts each known dollar once and never under-reports. Summing would double-count. |
| F2-02 cache | 30 s, day-scoped, invalidated on `log_usage` | The gate asks once per ~3 s poll. 30 s removes ≥9 of 10 reads and still notices another worker within two poll intervals. A write drops the cache so the next check is not stale. |
| F2-02 DB failure | Warn + fall back to memory | The worker must never be blocked or crashed by a ledger read. Tested for a raised exception and for `get_db()` itself raising. |
| F2-02 `persist=False` | No database access at all | It is a scratch/inspection router (cost previews, tests); giving it a DB read would make pricing calls hit the network. Tested with `get_db` mocked to fail if called. |
| F2-03 partial shape | Still saveable | Only *omitted* fields are defaulted, the banner names the wrong-typed ones, and the operator sees what will be written. A hard failure is different: nothing was read, so nothing may be written. |
| F2-07 auth | Exact-path public, POST-only, 10 KB cap, log-only | Browsers do not send cookies with CSP reports. The route exposes no data and accepts no instruction. |
| F2-07 policy | Still `Content-Security-Policy-Report-Only` | Out of scope by the brief; this run only gives it somewhere to report. |
| F2-09 approach | `IF NOT EXISTS` on 014 + a folder-wide scanner test | The test covers every migration from 014 up, so this class cannot return unnoticed. |

## 4. Owner actions required

These cannot be done from the repo.

1. **Check the live CHECK name before applying 031.**
   `select conname, pg_get_constraintdef(oid) from pg_constraint
    where conrelid = 'public.reports'::regclass and contype = 'c';`
   The migration drops `reports_prediction_status_check` (the auto-name the canonical
   schema produces). If the deployed database named it differently, rename the `DROP`.
   Then apply `migration_031_prediction_status_unavailable.sql`. Until it is applied, a
   failed prediction stage still loses the report.
2. **Decide on `migration_014`.** The repo's `db/reviewed_migrations.py` exists so an
   *applied* migration is never edited (its checksum is in the production ledger).
   F2-09 edits 014 anyway, as the brief directed. `IF NOT EXISTS` is semantically inert
   on an already-applied database, and the ledger entry was removed (not re-pinned) with
   the reason recorded. If you would rather keep the "never edit an applied file" rule
   absolutely, revert `e2311f7`'s 014 change and keep only the new scanner test — the
   fresh-build path then stays broken, which is the status quo.
3. **Confirm the live `usage_events` shape** before relying on F2-02's aggregate:
   the query reads `estimated_cost_usd` and `timestamp`. If production has rows with a
   null `timestamp` or a text cost, the read returns 0 and only memory counts (it will
   not crash, but the cap would be wrong).
4. **Apply `migration_014`? No.** It is already applied; nothing to do unless you take
   option 2.
5. **S-04:** `competitor_check_runs.status` still allows `refused` with no writer. Either
   drop the value in a future migration or document it as reserved. Not guessed here.

## 5. Nothing was fixed by weakening a check

- No test was deleted. Two contract tests were **updated** because the contract changed
  on purpose: the public-path list (adds `/api/csp-report`, with a new assertion that
  `/api/csp-report/extra` is still private) and the scheduler-hour parity regex (accepts
  `env_int`, same documented default 3).
- The reviewed-migrations allowlist **shrinks** for 014 and gains 031 with a written
  justification; it was not widened silently.
- The RUN 14 audit specs that asserted the old, wrong behaviour were replaced with a
  skip pointing at the promoted spec (F2-03) or inverted to the new contract (F2-07
  headers). Neither is left asserting something false.
- The F2-02 probe needed a shared ledger to observe persistence: its RUN 14 form built
  both "processes" with `persist=False`, which by contract has no ledger. It now injects
  an in-memory `usage_events` table and drives the real gate. It still fails on the old
  code and passes on the new.

## 6. Known limits of this run

- **No database.** F2-01's migration, F2-02's SQL and F2-09's re-run are verified by
  parsing and by unit tests against fakes; the real Postgres check is the owner's step 1.
- **`check_quality_gap_verdict.py` still exits 1.** It models a report with no checks
  map at all. Its companion, `check_quality_gap_reachable.py`, proves the worker never
  produces that shape (the stage marks the checks unavailable itself), so the RUN 14
  finding was withdrawn rather than fixed. The probe is kept as evidence of that.
- **Python 3.13 vs CI 3.11** and the 4 YAMNet skips are the same environment delta as
  RUN 14, not a product difference.

## 7. Suspected items — no change

| ID | Decision | Why |
|---|---|---|
| S-01 | No change | The dashboard tile is labelled "QC PASS RATE" and its sub-copy says "Reports with a PASS verdict"; it counts what it says it counts. Not provably wrong without a live DB. |
| S-02 | Backlog | An expired PDF still looks downloadable in the History row, but the click answers 409 with the honest sentence. A row badge would be nice; it is not a wrong value. |
| S-03 | No change | Strategic-only findings print "Passed" by design (they are filtered on both surfaces). Changing it is a product decision, not a bug fix. |
| S-04 | Owner decision | Schema-only dead value with no reader. Removing it needs a migration the owner should own. |

---

## 8. Merge with `main` and the merged-tree gates

`origin/main` advanced to **`c7ff654`** after this branch was cut (PR #97 merged the RUN 14
audit branch), so the branch was merged with main rather than fast-forwarded.

Merge commit: **`c639d41`**. Three add/add conflicts, all in audit-harness files this run
rewrote, all resolved to the RUN 15 version:

| File | Why `--ours` |
|---|---|
| `e2e/audit/evidence.audit.spec.mjs` | main's copy still asserts the F2-03 defect; keeping it would reintroduce a spec that requires the bug |
| `e2e/audit/headers.audit.spec.mjs` | main's copy asserts "no CSP collector"; the fix makes that false |
| `final-check-2-assets/check_daily_budget_resets.py` | main's copy cannot observe the F2-02 fix (no injected ledger) |

**The merge changed no product file.** `git diff --cached HEAD -- cosmetics-video-qc` was
empty before the merge commit; the rest is the audit evidence main already carried
(104 screenshots + JSON captures).

Every gate was re-run on the merged tree. Nothing moved:

| Gate | Pre-merge | Merged tree (`c639d41`) |
|---|---|---|
| pytest | 1709 passed / 6 skipped | **1709 passed / 6 skipped** (462.66 s) |
| ruff | clean | **clean** |
| npm test | 968 | **968** |
| lint | 0 errors / 115 warnings | **0 errors / 115 warnings** |
| build | OK, 8 Turbopack warnings | **OK, 8 warnings** (1.3 s) |
| Playwright | 356 ×2 | **356 (10.5 m) + 356 (9.5 m)** |
| npm audit --omit=dev | 0 | **0** |
| RLS/config probe | 26 | **26** |
| audit probes | all 0 | **all 0**, controls 0 |

### One environment failure, found and explained

The first post-merge run B failed 6 auth specs (`waitForURL` timeouts, all in
`auth-invite-reset-r9.spec.mjs`). Cause: a **stale Playwright process from an earlier run**
was holding port 54321 with its fake GoTrue provider, and `ensureFakeSupabaseStrict`
reuses any provider that answers `fake-gotrue` on that port — including one belonging to a
different run. Run A had consumed the provider's one-shot invite tokens, so run B's token
flows failed. Killing the stale PID and re-running both suites produced 356 + 356 with no
failures, and the auth spec alone passed 17/17 on a clean port.

This is the F-27 failure mode from a source F-27's fix does not cover: the guard
distinguishes *a foreign process* by endpoint identity only, not by run. It is
test-infrastructure only (CI is a fresh VM per job) and it is **not introduced by this
branch** — recorded here, not fixed, to keep this run's scope closed. A future fix would
tag the provider with a run id and reject a provider whose tag is not ours.

