# Trends (TikTok viral-reel finder) — Phase 0 audit

Status: **read-only audit complete. No application code written, no migration applied, no Apify run, no Fly command, no commit.** This document is the only file created.

Branch to create when Phase 1 is approved: `feature/trends-reels` (from current HEAD).

---

## 1. Verified file map

Legend: **NEW** = add, **MOD** = change an existing file, **PRE** = the two pre-approved one-line/one-block edits.

### Backend

| Path | Kind | Purpose |
|---|---|---|
| `backend/trends/__init__.py` | NEW | package |
| `backend/trends/apify_scan.py` | NEW | builds the exact scan input, calls the actor on workload `trends`, returns items + run_meta |
| `backend/trends/normalise.py` | NEW | Apify item → `trend_items` row (uses the attached sample) |
| `backend/trends/scoring.py` | NEW | outlier, share rate, filters (14-day age, ads, 5 000 views), dedupe-by-video-id, first-seen preservation |
| `backend/trends/covers.py` | NEW | cover download/downscale/store under `trends/covers/` (mirrors `competitors/preview_cache.py`) |
| `backend/trends/video_save.py` | NEW | 100 MB-capped video download → `trends/videos/`, 30/60-day expiry, deletes **object only** |
| `backend/trends/repository.py` | NEW | all SQL for the three tables (no direct writes elsewhere) |
| `backend/trends/worker.py` | NEW | the three job handlers (scan / video save / cleanup) |
| `backend/trends/cli.py` | NEW | direct local entry points used in Phase 1 (no Fly wake) |
| `backend/db/migration_050_trends.sql` | NEW | tables, indexes, RLS lockdown |
| `backend/db/migration_050_trends_down.sql` | NEW | rollback (drops only what 050 created) |
| `backend/tests/test_trends_normalise.py` | NEW | normaliser against the attached sample |
| `backend/tests/test_trends_scoring.py` | NEW | outlier/share/filters/dedupe/first-seen |
| `backend/tests/test_trends_expiry.py` | NEW | 30-day reset, 60-day hard cap, re-download cycle |
| `backend/tests/test_trends_migration.py` | NEW | additive/idempotent/`IF NOT EXISTS`/no `DROP COLUMN` lints |

### Frontend

| Path | Kind | Purpose |
|---|---|---|
| `frontend/src/app/trends/page.jsx` | NEW | one page, two tabs |
| `frontend/src/app/trends/TabBar.jsx` | NEW | **copy** of `product-intel/TabBar.jsx` (allowed; not edited) |
| `frontend/src/app/trends/useTrendsDialog.js` | NEW | **copy** of `competitors/useDialogBehaviour.js` (allowed; not edited) |
| `frontend/src/app/trends/{Grid,Card,Popup,Shortlist,Filters,ScanDialog,SeedSettings}.jsx` | NEW | grid, modal player, shortlist, filters, cost-confirm, seed editor |
| `frontend/src/app/trends/trendsTheme.js` | NEW | scoped tokens copied from Competitor Intel |
| `frontend/src/app/api/trends/items/route.js` | NEW | GET list + PATCH status/note/format |
| `frontend/src/app/api/trends/scans/route.js` | NEW | GET runs, POST enqueue (auth + caps + spend cap) |
| `frontend/src/app/api/trends/scans/estimate/route.js` | NEW | estimate at $0.006/result, labelled estimate |
| `frontend/src/app/api/trends/seeds/route.js` | NEW | GET/PATCH seed list with per-seed counts |
| `frontend/src/app/api/trends/shortlist/route.js` | NEW | POST → background video-save job |
| `frontend/src/app/api/trends/play/route.js` | NEW | POST → fire-and-forget expiry reset, returns presigned URL |
| `frontend/src/app/api/trends/video/retry/route.js` | NEW | POST → fresh download cycle |
| `frontend/src/app/api/cron/trends-cleanup/route.js` | NEW | daily cron, `isCronAuthorized` |
| `frontend/src/lib/trends/*` | NEW | client fetchers, formatting, tone map, poll helper |
| `frontend/tests/trends*.test.mjs` | NEW | unit tests |
| `frontend/tests/trendsImports.test.mjs` | NEW | static import guard (copy of `productIntelImports.test.mjs`) |
| `frontend/e2e/trends-*.spec.mjs` | NEW | Playwright, fake harness |
| `frontend/src/app/components/NavLinks.jsx` | **PRE** | ONE line: `{ href: "/trends", label: "Trends", icon: ... }` immediately after Competitor Intel |
| `frontend/next.config.mjs` | **PRE** | ONE directive: `frame-src https://www.tiktok.com` in the report-only CSP |
| `frontend/vercel.json` | MOD | second daily cron entry |
| `frontend/vercel.json` is not a package/config dependency: allowed by the task ("add a second daily cron"). | | |
| `frontend/src/app/settings/page.jsx` | MOD | add 2 token slots + a "Trends sources" section |
| `frontend/src/lib/settingsKeyPolicy.js` | MOD | add `APIFY_API_TOKEN_TRENDS_1/_2` to `KEY_GROUPS.apify` |
| `frontend/src/lib/supabaseAuthMiddleware.js` | MOD **(extra — see §6)** | add the exact public path for the new cron route |
| `frontend/src/lib/s3Server.js` | MOD **(extra — see §6)** | add a `deleteObject(key)` helper (cron needs it) |

### Not in the original map but required

| Path | Reason |
|---|---|
| `frontend/src/lib/supabaseAuthMiddleware.js` | Cron routes are public by **exact path**, never prefix. Without this the new cron 401s. |
| `frontend/src/lib/s3Server.js` | There is **no delete helper** today; the cron must delete through this file per the task. |
| `backend/worker/runner.py` | Only if we reuse the on-demand worker (recommended — see §3). New run-type branches only. |
| `backend/competitors/apify_client.py` | No change needed: `_get_tokens("trends")` already resolves `APIFY_API_TOKEN_TRENDS_1/_2`. Confirm only. |

---

## 2. Verified integration points

1. **`scraper_runs.run_type` has no CHECK constraint.** Migration 012/028 add columns only. New run types (`trends_scan`, `trends_video_save`, `trends_cleanup`) are additive with **no DDL**.
2. **`scraper_runs` has a partial unique index** `uq_scraper_runs_active_scope (scope_key) WHERE status IN ('queued','running')`. Any trends enqueue must write a distinct `scope_key` (e.g. `trends_scan:tiktok:all`) or it will collide.
3. **Worker dispatch** (`backend/worker/runner.py`) currently falls through: a non-competitor `run_type` would run the competitor ingest. New types therefore need **explicit branches**, and the final `else` must stay as it is for competitors.
4. **Token pool is already generic:** `_get_tokens(workload)` builds `APIFY_API_TOKEN_{WORKLOAD}_1/2` (it does not read Settings/DOM). So `trends` works from env alone; no `apify_client.py` change is required — only the **Settings UI** and `settingsKeyPolicy` need the two new names so they can be entered and saved.
5. **Settings save gate:** `api/settings/keys/route.js` → `extractDirtyKeyUpdates` + `isAllowedKeyName` from `settingsKeyPolicy.js`. Adding to `KEY_GROUPS.apify` is necessary **and sufficient** for the new names to save.
6. **Token docs:** `docs/competitor-intel-runbook.md` §"Token slots" is the documented table → add one row `TikTok trends | APIFY_API_TOKEN_TRENDS_1, _2`. (Allowed: the task says add there if the audit says so; it does.)
7. **Route protection:** `middleware.js` → `isPublicPath` uses **exact** `PUBLIC_PATHS` plus `/_next/*` prefixes. A new `/api/cron/*` route is **not** public automatically → must be added to `PUBLIC_PATHS` (one line).
8. **Cron budget:** `frontend/vercel.json` has **one** cron today. A second daily cron stays inside the Hobby limit.
9. **S3 delete:** the frontend `s3Server.js` exports presign/put/get-HEAD only — **no DeleteObject**. The cron therefore needs a new `deleteObject` helper there.
10. **RLS convention (007 + 032–049):** `ENABLE ROW LEVEL SECURITY` + `REVOKE ALL … FROM PUBLIC, anon, authenticated` + `GRANT … TO service_role`. Migration 050 must mirror this exactly.
11. **Migration `_down` contract:** `migrate.py` **skips** `*_down.sql` when discovering/applying (line 72) — a `_down` file is a documented rollback artifact, **not** executed by `--apply`. 046/047/048 have no `_down`; that is accepted. I will still ship `migration_050_trends_down.sql` as the task asks; it will not be run.
12. **Tab / dialog reuse:** `product-intel/TabBar.jsx` (pill tab bar, roving focus) and `competitors/useDialogBehaviour.js` + `lib/dialogA11y.js` (focus trap, Esc, scroll lock, focus restore) are copied into the Trends scope, not edited.
13. **Auth pattern for mutating routes:** `getCurrentUser()` from `lib/supabaseAuthServer` + `internalError` from `lib/apiError`, exactly as `api/product-intel/scans/route.js`. `getServerSupabase()` uses `SUPABASE_SERVICE_ROLE_KEY`, so a server-side insert bypasses RLS.
14. **Playwright:** `trace: on-first-retry`, `screenshot: only-on-failure`, `video: off`, viewport 1440. The task requires trace/screenshot/video at 1440/820/390 for the Trends spec → the spec(s) will set `test.use({ trace:"on", screenshot:"on", video:"on", viewport })` per width rather than editing the global config.
15. **Product Intel precedent:** it **does** use a separate job table (`product_intel_scans`) and a dedicated worker. That is the precedent for a separate job table *if* `scraper_runs` is genuinely unsuitable — see §3 for why it is still suitable here.

---

## 3. Worker choice — recommendation

**Reuse the on-demand worker** (`backend/worker/runner.py` + `scraper_runs` + `claim_next_scraper_run`) with three new `run_type`s and **no new job table**. Reasons:
- `run_type` has no constraint; the claim RPC and `scope_key` already support any workload.
- The task's default preference is reuse, and Product Intel's separate table was needed for a long-running, multi-store, resumable scan — the Trends pieces are short jobs.
- **Concrete blocker to fix in reuse:** the dispatch fall-through. I will add explicit `elif run_type == "trends_scan" | "trends_video_save" | "trends_cleanup"` branches **before** the competitor branch, leaving the existing `else` intact. This is the only `runner.py` change and it is additive.

Payload for each run lives in `scraper_runs.details` (JSONB) with an explicit `scope_key`, so `claim_next_scraper_run` needs no change.

---

## 4. Video download plan

- **Preferred method confirmed feasible:** `clockworks/tiktok-scraper` with `postURLs: [url]` and `shouldDownloadVideos: true` is a **charged add-on** that writes the MP4 into a **Key-Value store** (per the actor docs; `videoKvStoreIdOrName` optionally names it). I will fetch that KV item with the same token, stream it, reject > 100 MB (and anything that is not `video/*`), and store under `trends/videos/<video_id>.mp4`. The Apify copy is then discarded.
- One difference from the task's assumption: the existing single-URL path (`competitors/refresh_actors.py` → `refresh_actor_for("tiktok")`) runs the **same actor** but hard-codes the workload to `"tiktok"` and passes `shouldDownloadVideos: False`. I will call `_call_actor_with_failover("trends", REFRESH_ACTORS["tiktok"], payload_with_downloads, run_meta)` — same actor id, same failover, but the **trends** token pool. That needs no edit to `refresh_actors.py`.
- **I am not proposing an alternative method.** If you prefer, I can instead store the Apify `mediaUrls`/download URL directly, but I recommend the KV approach because the link is short-lived.
- **Cost note:** the download add-on is charged separately from the per-result price, so the Phase-1 single-video test may cost slightly more than $0.006. I will keep the whole Phase-1 spend under $0.30 and report actuals.

---

## 5. Cleanup, expiry, and the image-rule exception

- **Play tracking:** `POST /api/trends/play` returns the presigned URL immediately, then fires `expires_at = min(shortlisted_at + 60d, now + 30d)` without awaiting (a `.then().catch()` on the server; the client does not wait). If the update fails, playback still works.
- **Expiry deletes the object only:** `trends/videos/…` is removed via S3 `DeleteObject`; the `trend_items` row, `cover_key`, note, format tag and TikTok link remain. The card shows "Video expired" + Re-download + Open on TikTok.
- **Re-download** starts a fresh 30/60-day cycle **only if** the original post is still retrievable (a `postURLs` fetch returning the item); otherwise the row stays "expired".
- **Cleanup runs in two places, no new scheduler:** (a) `vercel.json` second daily cron → `/api/cron/trends-cleanup` (auth: `isCronAuthorized`, `CRON_SECRET`), deleting expired objects via the new `s3Server.deleteObject`; (b) an opportunistic sweep on Shortlist tab load calling the same server-side routine, rate-limited by a short "last sweep" guard.
- **Lifecycle:** do **not** touch lifecycle rules and do **not** run `python -m storage.s3 --configure`. Confirmed: `EXPIRING_PREFIXES = ("uploads/","videos/","frames/","healthcheck/")`, and prefix matching is `startswith`, so `trends/videos/` is **not** covered by `videos/`. **Proposal only (not applied):** later add a 61-day lifecycle backstop scoped to `trends/videos/` as a safety net for orphans.
- **Image-rule exception stated for your confirmation:** the app-wide rule "the server never fetches or stores images" is about Product Intel store photos. `backend/competitors/preview_cache.py` already downloads/downscales/stores previews under `competitor-ads/previews` and `competitor-posts/previews`. Trends covers follow that precedent: download at scan time, ≤400 KB, downscale with Pillow, `trends/covers/`, presigned URL re-issued on read, never raises into the scan. **This is a documented exception and needs your explicit sign-off.**

---

## 6. Conflicts with the decisions (need your decision)

1. **Cost per result is unverified at $0.006.** The Apify listing says "**from $1.70 / 1,000 results**" (~$0.0017) and paid-plan discounts make it lower. Your observed $0.726 / 8 queries ≈ $0.006 per *result* is plausible only if ~120 results were returned. I will implement $0.006 as the **default** estimate, clearly labelled "estimate", and read the real `usage_total_usd` per run (already surfaced by `_call_actor_with_failover`). **Question:** keep 0.006, or make it a Settings value?
2. **Two files outside the map are required** (`supabaseAuthMiddleware.js` for the cron public path; `s3Server.js` for DeleteObject). The task permits extra edits "only if the audit proves they are needed" — this is that proof. Approve?
3. **`APIFY_API_TOKEN_TRENDS_*` in Settings needs the label text.** I propose "TIKTOK TRENDS (REEL FINDER)". The pool header currently hard-codes "14-ACCOUNT … /14 Configured"; adding two slots makes it 16. I will change that number to 16 (a UI-only count). Approve?
4. **`refresh_actors.py` reuse:** I will **not** edit it; I will call `_call_actor_with_failover("trends", …)` directly from `backend/trends/video_save.py`. If you would rather have a small `fetch_one_tiktok(workload=…)` helper in `refresh_actors.py`, say so and I will add it as a one-function change.
5. **Migrations will not be applied in Phase 1.** There is **no disposable dev database** in the repo (no `supabase/` dir, no local functions; `backend/.env` points at the production `https://agogyqzejgtdtilwyxci.supabase.co` host). Per your rule — "Apply migrations only to a disposable dev database if one exists; otherwise stop and tell me" — **I need you to either provide a disposable DB URL or explicitly authorise applying 050 to that project.** Without one, Phase 1 can still do the normaliser/scoring/cover/video tests against fixtures and the **paid scan**, but the DB writes cannot be exercised.
6. **Public-path security note:** adding `/api/cron/trends-cleanup` to `PUBLIC_PATHS` is required for Vercel's cron to reach it; the route itself enforces `CRON_SECRET`. This matches the existing competitor cron. Confirm you are comfortable with that pattern being reused.

---

## 7. Risks

| Risk | Mitigation |
|---|---|
| TikTok actor input names drift | Pinned by the docs above + a unit test that asserts the exact input dict |
| `scope_key` unique index blocks a second scan | Distinct scope keys; return a clear "already queued" instead of a 500 |
| Run-type fall-through runs the competitor ingest | Explicit branches + a test asserting unknown types still route as today |
| Video add-on cost overlaps the $0.30 test cap | Tiny caps, one video, report actual `usage_total_usd` |
| Covers exceed 400 KB | Same Pillow downscale path as `preview_cache.py` |
| Expiry deletes a video still being played | Presigned URL is 1 h; deletion only after `expires_at`; replay resets to 30/60 d |
| Cron double-deletes | Idempotent: `DeleteObject` on a missing key succeeds; rows never deleted |
| Two sources of truth for expiry | Single `expires_at` column, always capped at `shortlisted_at + 60d` |
| RLS leak | Same lockdown as 007/032–049; all reads/writes via service role server-side |
| Library filename collisions | Key = `trends/covers/<video_id>.<ext>` and `trends/videos/<video_id>.mp4` |

---

## 8. Paid-run budget for Phase 1 (for approval)

- ONE capped search scan: ≤ 2 results × 8 queries (≤ 16 results), **$0.30 total ceiling**.
- ONE single-video download (charged add-on).
- Both finish within ~2 minutes each.
- Will report: actual cost, item count, how many pass filters, cover stored + presigned, video bytes, and `expires_at` after shortlist and after a simulated play near the 60-day cap.

---

**STOP.** Awaiting your written approval — including decisions on §6.1–§6.6 — before creating the branch and writing any code.
