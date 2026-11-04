# Cosmetics.lk Video Analyzer — Implementation Plan

**Single source of truth.** Replaces `spec.md`, `NOW/*.md`, `AUDIO/*.md`, `README.md`, `DEPLOYMENT.md` and the Phase 0 evidence file.
Final version, 2026-11-01. Location: `cosmetics-video-qc/IMPLEMENTATION_PLAN.md`.

**How to use:** one prompt at a time, top to bottom. Each prompt in section 6 is copy-paste ready for Cline (DeepSeek). When the agent finishes, paste its report (format in section 4) to Claude for review before starting the next prompt. The agent ticks its box in section 5 and adds one line to the progress log.

**Size:** 6 phases, 11 prompts. Where a prompt has Part A / Part B, the agent runs the tests after each part and stops to report if Part A fails.

---

## 1. Project scope

**What it is.** An internal tool for the Cosmetics.lk media team. A person uploads a video, picks platforms (TikTok, Instagram, Facebook, YouTube), and gets a QC report: timestamped findings (Must-Fix / Recommended / Strategic), content understanding, comparison with own and competitor content, music detection, and, only if no Must-Fix remains, a performance forecast as a range (p25/p50/p75) with a confidence level.

**Pages.** Dashboard, Analyzer (upload → QC → intelligence → prediction → What-If), Competitor Intelligence (posts, ads, scraper status), Settings (rules, accounts, keys, costs, people). Login: Supabase Auth email + password for the media team only. No roles; every signed-in member sees all analyses. Accounts are created, and access removed, in the Supabase dashboard.

**What we are doing now.** Most of V1 is built. This plan finishes it:

1. Move to the new stack (section 2), add login, and test everything locally.
2. Make the report accurate on real videos (golden-video checks).
3. Finish the missing pieces (real YAMNet, real LUFS, people roster, history, PDF, cost view).
4. Add Sentry and CI.
5. Host it last.

**Done means (V1).** A team member signs in, uploads a video, picks platforms, leaves and comes back, and sees: timestamped findings with evidence, own and competitor comparison, novelty/repetition, people context, music result (`UNKNOWN` is never a licensing claim), a forecast range only after Must-Fix is cleared, and an exported PDF. Settings changes need no code edits.

**Out of scope for now.** Prediction v2 ML (needs hundreds of labeled actuals), native platform APIs (YouTube/Instagram/TikTok), roles, audit log, in-video product recognition, TwelveLabs, music recommendations, MarketMirror price monitoring.

---

## 2. Stack (locked)

| Area | Choice | Notes |
|---|---|---|
| Frontend | Next.js 14 (App Router), React 18 | Existing code. Vercel later. |
| Database / queue | Supabase Postgres (new project) | Job queue, findings, embeddings (pgvector, 768 dims). Fresh schema, no data to migrate. Kept over Neon: all data access already goes through Supabase clients, and Neon does not replace auth. |
| Login | Supabase Auth (email + password, sign-ups disabled, users added in the dashboard) | P1.2. Replaces the browser Basic Auth prompt. No roles. |
| Video storage | Tigris (S3-compatible object storage), private bucket | Replaces Supabase Storage. Free allowance is about 5 GB, so a 14-day delete rule. Provider-neutral `S3_*` settings, so it can be swapped for R2, B2 or anything S3-compatible by editing `.env`. Also holds PDFs and people reference crops. |
| Worker | Python 3.11 daemon (`python -m worker.runner`) | Runs locally in the Anaconda environment named **MAIN** (Python 3.11). Docker + host chosen in Phase 6. |
| AI | `gemini-3.1-pro-preview` via `google-genai` SDK | Whole-video vision and events, judge, narrative, transcription and person detection, all on 3.1 Pro while testing. Per-stage overrides (P2.1) let us move a stage to a cheaper model later. Embeddings `gemini-embedding-001`. No Groq/Whisper. |
| Deterministic | FFmpeg, OpenCV | Unchanged. |
| Music | YAMNet (real), ACRCloud, SongFinder (RapidAPI) | Detector is currently a stand-in, see section 3. |
| Scraping | Apify (competitors, ads, YouTube) | Unchanged. Own accounts are **not** scraped (P4.4 user decision). |
| People / speakers | Gemini 3.1 Pro: detect people per video, match against a roster of reference crops (in object storage) | Replaces Face++. Accuracy gate in P4.2. |
| Monitoring | Sentry (Python + Next.js) | P5.1. |
| CI | GitHub Actions, Dependabot, gitleaks | P5.1. |
| Agent | Cline + DeepSeek in VS Code | Prompts are short, self-contained and testable. |

---

## 3. Current state (verified in the code, Nov 2026)

**Built and working (tests green at last run: 133 backend passed / 1 skipped, 31 frontend):** upload → job queue → 8-stage pipeline (preprocessing, speech+music, classification, vision events, QC judge, intelligence, prediction, report); judge and Must-Fix prediction gate; novelty (SHA-256 + dHash); prediction v1, What-If, feedback/calibration; competitor posts, ads and YouTube via Apify; Settings with masked keys and admin-key protection; health endpoint; atomic job claim.

**Known gaps found in review (these drive the phases):**

| # | Gap | Fixed in |
|---|---|---|
| G1 | `music/detector.py` is an **energy stand-in**, not YAMNet. Real YAMNet code exists only in `AUDIO/AudioTest (1).ipynb`. | P3.1 |
| G2 | Loudness is RMS dBFS, not real LUFS. | P3.1 |
| G3 | Backend uses deprecated `google.generativeai`. | P2.1 |
| G4 | Transcription uses Groq Whisper. | P2.1 |
| G5 | Video upload/download uses Supabase Storage. | P1.2 |
| G6 | `.github/workflows/ci.yml` was missing from the zip. | P5.1 |
| G7 | The Phase 0 cleanup (removing `legacy/` and 6 orphan modules) was not applied and is considered wrong. The user deletes those files manually. Agents must not delete or restore them. | User |
| G8 | Accuracy work: "stop fabricating" commits are on main; `pr-02/bind-keyframes` is pushed but unmerged; `eval/` has no sources on main. | P3.1 |
| G9 | Presenter identity is built on Face++, which we no longer use. | P4.2 |
| G10 | Migrations 001–018 are for the old database. A fresh project uses `supabase_schema.sql` only. | P1.1 |
| G11 | Next.js 14 has known advisories (accepted for an internal tool). Upgrade before public hosting. | P6.1 |
| G12 | The app is protected by a browser Basic Auth prompt (`middleware.js`), not real accounts. | P1.2 |
| G13 | Gemini sees only 5–10 keyframes (one still every 3–5 s) for classification, visual, brand and narrative reviews, not the whole video. A whole-video 3.1 Pro prompt found every camera move and transition within about 0.3 s; stills cannot. | P3.2 |
| G14 | Camera intervals from OpenCV are collected but never become report events. `EventExtractor`, `ConsensusJudge` and `extract_camera_chunked_frames` exist but nothing calls them. | P3.2, P3.3 |

**Lessons to keep (do not relearn):**
- Gemini `video_metadata.fps` is capped at 24. Start with Google's default video sampling (a whole-video 3.1 Pro prompt already found every camera move within about 0.3 s) and raise it only if the harness shows misses. Never reuse the name `fps` for the native video frame rate (this once silently overwrote the sampling value).
- Gemini must see the WHOLE VIDEO for visual understanding. Snapshots miss short events (a 0.2 s zoom, a flash).
- Prompt shape matters more than model: a forced multi-category taxonomy made every model miss a zoom. Keep the dedicated camera-only pass.
- Editorial flash-cuts between takes are shot boundaries, not camera motion (camera prompt Example 9).
- Token use is not linear in fps. Do not scale cost estimates linearly.
- Deterministic facts (blur score, loudness, scene cuts) come from OpenCV/FFmpeg. The LLM is never the only source of an objective fact.
- Additive changes over rewrites. Dry-run defaults before live API calls.

---

### 3b. Existing code map (reuse and extend; do not recreate)

| Area | Already exists | Prompts that touch it |
|---|---|---|
| Worker / pipeline | `backend/worker/`: `runner.py` (daemon; `--single-video`, `--platforms`, `--output-json`), `orchestrator.py`, `stage_runner.py`, `job_claim.py`, `deploy_gate.py`, `cost_router.py` (usage/cost), `heartbeat.py`, `cleanup.py`, `retry.py`, `hard_deadline.py`, `recovery_cli.py`, `runtime_config.py`, `providers/base.py` | P1.2, P2.1, P5.1 |
| AI agents and prompts | `backend/agents/` (`base.py` holds `call_gemini` and embeddings; `classifier`, `event_extractor`, `judge`, `brand`, `audio`, `narrative_features`, competitor agents); `backend/prompts/*.txt`; `backend/rules.json` | P2.1, P3.2 |
| Preprocessing | `backend/preprocessor/`: `extract_frames.py`, `opencv_motion.py`, `consensus_judge.py`, `audio_loudness.py`, `transcribe.py` | P2.1, P3.1 |
| Music | `backend/music/`: `detector.py` (stand-in), `orchestrator.py`, `models.py`, `providers/acrcloud.py`, `providers/songfinder.py` | P3.1 |
| People | `backend/intelligence/presenter.py` (idempotent registry flow), `facepp_client.py` (to be removed), `similarity.py` | P4.2 |
| Prediction | `backend/prediction/` (`retrieval`, `scorer`, `timing`, `what_if`, `calibration`, `feedback`) | none (do not change) |
| Competitors / ads / scrapers | `backend/competitors/` (`ingest_competitor.py` CLI with `--platform --account --n --ads --all --force`, `apify_client.py`, `ad_fingerprint.py`, `scheduler.py`), `backend/scrapers/` (`run_scraper.py`, `single_post.py`, `config.py`, platform folders) | P4.1 |
| Database | `backend/db/`: `supabase_schema.sql` (full schema, RLS, RPCs), `client.py`, `init_db.py` (checks required tables, seeds competitors), `seed.py`, `manage_competitors.py`, `query_stats.py`; `migration_*.sql` are for the OLD database | P1.1, P1.2, P4.2, P4.3 |
| Export | `backend/export/`: `export_pdf.py`, `export_json.py`, `export_csv.py` | P4.3 |
| Config | `backend/config/`: `api_keys.py` (key pools), `provider_settings.py` | P2.1, P4.2 |
| Scripts | `scripts/`: `build_support_archive.py`, `check_health_payload.py` | P5.1 |
| Eval data folders | `eval/ground_truth/` and `eval/transcripts/` exist (empty in the zip). Put golden expectations there. | P3.1, P4.2 |
| Frontend | pages: `/` (dashboard), `/analyzer`, `/competitors`, `/settings`; API routes under `src/app/api/` (`analyze`, `analyze/upload-url`, `analyze/[jobId]`, `competitors`, `dashboard`, `health`, `prediction/*`, `settings/*`, `what-if`); `src/lib/` (`supabaseBrowser.js`, `supabaseServer.js` = service role, `adminAuth.js`, `basicAuth.js`, `settingsKeyPolicy.js`, `reportMapping.js`, ...); components `NavLinks`, `SystemStatusBadge`, `WhatIfSimulator`, `PostLinkingPanel`, `DiagnosticBreakdownModal`; `src/middleware.js` | P1.2, P4.2, P4.3, P5.1 |
| Storage | Nothing yet. P1.2 creates `backend/storage/s3.py` (provider-neutral, `S3_*` env vars). | P1.2, P4.2, P4.3 |
| Tests | `backend/tests/` (34 files) and `frontend/tests/` (8 files). Add tests next to the existing ones. | all |
| Unwired but intended (used in P3.2/P3.3) | `preprocessor/consensus_judge.py` (`ConsensusJudge`), `extract_camera_chunked_frames` in `preprocessor/extract_frames.py` (P3.2 wired `VisualEvent` + `analyze_camera_and_focus_opencv` into report events) | P3.3 |
| Orphans, do NOT wire up | `legacy/`, `agents/hashtag.py`, `agents/trend.py`, `agents/sound.py`, `context/`, `scrapers/own_account.py`, `preprocessor/scene_detect.py`, `frontend/src/lib/supabase.js`. The user deletes these manually. | none |

---

## 4. Rules for every agent run

1. Read sections 1–4 of this file first, then only the files the prompt names.
2. Small, additive diffs. Do not rewrite a module unless the prompt says so. Keep function signatures that tests use.
3. Never print, log, commit or paste secret values. Use names only. Secrets live in ignored `.env` / `.env.local`.
4. Do not touch: `supabase_schema.sql` RLS/RPC logic, `worker/job_claim.py`, `worker/deploy_gate.py`, admin auth helpers, unless the prompt says so.
5. Run the prompt's tests. Paste the real output. If a test fails, fix it or report it. Never delete or weaken a test to make it pass.
6. If something is ambiguous or a needed input is missing, stop and ask the user. Do not guess.
7. Max 3 fix iterations on one problem, then report what you tried.
8. When done: tick the box in section 5, add one line to the progress log, list files changed.
9. Optional: add `.clinerules` containing "Always read IMPLEMENTATION_PLAN.md sections 1–4 before any task."
10. Final report format (so it can be reviewed): (a) prompt id; (b) files created/changed; (c) exact test commands with pass/fail counts; (d) live-test output with secrets removed; (e) anything skipped, failing or uncertain; (f) the one-line progress-log entry; (g) existing code you reused, and any duplicate implementations you found. Do not start the next prompt.
11. **NO DUPLICATION. This project is already about half built.** Before creating any file, function, API route, table, env var or script: (1) search the repo for the names and keywords (grep/ripgrep, and list the folder); (2) if something similar exists, modify or extend it; (3) only create the new files the prompt names; (4) if you find two implementations of the same thing, stop and ask. Never create `*_new.py`, `*_v2.py`, copies or parallel modules. Do not delete anything you did not create unless the prompt says so. Section 3b lists what already exists.
12. **Schema changes:** the database already exists, so add idempotent statements to the end of `backend/db/supabase_schema.sql` (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, RLS enabled on every new table, no grants to anon/authenticated), then apply with `python -m db.init_db --apply db/supabase_schema.sql` and re-run `python -m db.init_db --verify`. Never run the old `migration_*.sql` files. The Supabase MCP is not used.
13. COMMIT AND TEST GATE (every phase and sub-phase / Part). (a) At the end of each phase or sub-phase run tests for everything created or changed, then the full suites: ruff check --config ruff.toml backend scripts eval; cd backend && python -m pytest tests -m "not supabase_integration" --ignore=tests/test_supabase_integration.py -q; if anything under frontend/ changed: npm test and npm run build; python eval/run_golden.py --dry-run. Report any failure. (b) Commit only if everything is green and the sub-phase DONE WHEN is met; otherwise do not commit, report instead. (c) Work on a branch <phase>-<slug> created from main. Do not push, do not merge; the user merges. (d) Before committing run git status, stage files by name (never git add -A), and confirm no .env, secrets, *.wav/*.mp4, eval/out or scratch files (_*.out, _*.err, _*.txt) are staged; add missing patterns to .gitignore. (e) Commit message: '<phase id>: <what changed> (tests: N backend, M frontend passed)'; say so if a live check is still open. (f) Never mark a phase done in section 5 until its DONE WHEN is met.
13. COMMIT AND TEST GATE (every phase and every sub-phase / Part)
a. At the end of each phase or sub-phase, run tests for everything you created or changed, then the full suites: `ruff check --config ruff.toml backend scripts eval`; `cd backend && python -m pytest tests -m "not supabase_integration" --ignore=tests/test_supabase_integration.py -q`; if anything under frontend/ changed: `npm test` and `npm run build`; and `python eval/run_golden.py --dry-run`. Report any failure; do not hide it.
b. Commit only if all of these are green and the sub-phase's own DONE WHEN is met. If anything fails, do not commit. Report it instead.
c. Work on a branch named `<phase>-<slug>` (for example `p3-2-whole-video`), created from main. Do not push and do not merge. The user merges.
d. Before committing, run `git status`. Stage files by name, never `git add -A`. Check that the staged list contains no .env, no secrets, no *.wav/*.mp4, no eval/out and no scratch files (`_*.out`, `_*.err`, `_*.txt`). Add any missing patterns to .gitignore.
e. Commit message: `<phase id>: <what changed> (tests: N backend, M frontend passed)`. If a sub-phase passes its tests but its live check is still open, say so in the message.
f. Never mark a phase done in section 5 until its DONE WHEN is met.
14. TOKEN DISCIPLINE. Never poll a background job with repeated sleep commands. Start it, note its pid and start time, then use ONE blocking wait sized to the job: Wait-Process -Id <pid> -Timeout <seconds>. Use 600 for one video, 1500 for a model comparison or --repeat 3, 1800 for a run over all four golden videos. If the wait times out, run exactly one status check (is the pid alive, and Select-Object -Last 40 of its log), then do at most ONE more wait with the same timeout. If the job is still running after that, stop and tell the user instead of waiting again. Print at most the last 40 lines of any log or test output and never re-read an output file you already read. Read only the plan sections the prompt names. Do not paste long outputs into your reply; give the summary table and the file path.
**Commands (Windows, Anaconda environment named MAIN):**

```
conda activate MAIN          # the user's main Anaconda environment (Python 3.11). Never use base.
cd "E:\1. Projects\Cosmetics.lk\Projects\Media Team\cosmetics-video-qc"

# backend tests
cd backend; python -m pytest tests -m "not supabase_integration" --ignore=tests/test_supabase_integration.py -q; cd ..
# lint (repo root)
ruff check --config ruff.toml backend scripts
# frontend
cd frontend; npm test; npm run build; cd ..
# run locally
cd backend; python -m worker.runner                      # worker daemon
cd backend; python -m worker.runner --single-video "path\to\video.mp4" --platforms tiktok,instagram
cd frontend; npm run dev                                 # http://localhost:3000
```

**Local environment notes (found in P1.1, do not "fix" these):**
- `ffmpeg` installed inside the MAIN conda environment is broken (conda-forge DLL collision, exit 0xC0000139). A working static build is at `C:\ffmpeg\bin`, and `backend/.env` points `FFMPEG_PATH` / `FFPROBE_PATH` at it. Use those variables. Do not `conda install ffmpeg` and do not try to repair the conda one.
- In MAIN shells `node`, `npm` and sometimes `git` may not be on PATH. Prefix per command: `C:\Program Files\nodejs` and `C:\Program Files\Git\cmd`.
- VS Code must use the MAIN interpreter (`~\anaconda3\envs\MAIN\python.exe`). There is no `.vscode/settings.json`.
- On a fresh database the worker pauses claims until the deploy gate is resumed: `python -m worker.deploy_gate resume` (already done for this project). Do not edit `worker/deploy_gate.py`.
- Storage settings: the code reads `S3_ENDPOINT_URL` and falls back to `S3_ENDPOINT_URL_S3` (the name currently in the `.env` files). Path-style addressing is used. Tigris answers CORS preflight with `Access-Control-Allow-Origin: *`; re-check when the production domain is added.
- Never put `.env` / `.env.local` in a zip you share. Use `python scripts/build_support_archive.py`, which excludes them.
- The git history is short (two commits). The user commits after each approved prompt. Agents do not commit or push unless told.

---

## 5. Status tracker

| Phase | Prompt | What | Done |
|---|---|---|---|
| 1 Foundation | P1.1 | Environment, baseline, new Supabase schema | [x] |
| | P1.2 | Object storage (Tigris) + login (replaces Basic Auth) | [x] |
| 2 AI stack | P2.1 | Gemini 3.1 Pro: SDK, cost guard, transcription (Groq removed) | [x] |
| 3 Accuracy | P3.1 | Golden-video harness + real YAMNet + real LUFS | [x] |
| | P3.2 | Whole-video Gemini analysis (replaces snapshots) | [x] |
| | P3.3 | Evidence-backed findings pass | [ ] |
| 4 Features | P4.1 | Apify and ads smoke test, seed scrape | [ ] |
| | P4.2 | People/speakers via Gemini (replaces Face++) | [ ] |
| | P4.3 | History, PDF export (object storage), cost view | [ ] |
| 5 Hardening | P5.1 | Sentry, CI, secret hygiene, key rotation | [ ] |
| 6 Hosting (later) | P6.1 | Dockerfile, choose host, deploy, acceptance | [ ] |

**Progress log** (agent appends: date, prompt, one line):

- 2026-11-01 — P1.1 — MAIN env (Python 3.11.15) verified; baseline 138 backend passed/1 skipped, 31 frontend, ruff clean; `supabase_schema.sql` (storage.buckets removed) applied over the Session pooler with the new `db.init_db --apply`; `--verify` exit 0: 37 tables all RLS on, pgvector installed, 11 RPCs present; worker polling + heartbeat online and frontend `/`, `/settings`, `/competitors`, `/analyzer` 200.
- 2026-11-01 — P1.2 — object storage moved to Tigris (`backend/storage/s3.py`, `--configure` applied CORS + 14-day lifecycle, `--check` OK, worker downloads via `s3.download_file`, presigned browser PUT); Supabase Auth login replaces Basic Auth (middleware `getUser()`, `/login`, sign-out, `created_by`/`created_by_email` applied and written server-side); backend 147 passed/1 skipped, frontend 48 passed, ruff clean, build OK; live: preflight+PUT+queued job, worker download+preprocessing, signed-out redirect, wrong password rejected, deleted user rejected.
- 2026-11-01 — P2.1 — google-genai 2.19.0 + gemini-3.1-pro-preview with per-stage overrides (GEMINI_MODEL_VISION/JUDGE/TRANSCRIBE/NARRATIVE); daily budget guard (DAILY_BUDGET_USD, default 5) blocks new jobs and real usage_metadata tokens are written to usage_events; transcription moved to Gemini (speaker tags, confidence, timestamp validation) and Groq removed from code, env, UI and requirements; backend 162 passed/1 skipped, frontend 48 passed, ruff clean, build OK; live: smoke_gemini $0.0015, jade_roller end-to-end report $0.18, golden WER 0.157 / 0.217 / 0.771 (the 0.771 reference file contains timestamp and speaker annotations).
- 2026-11-02 — P3.1 — `eval/run_golden.py` calls the existing `--single-video` path, writes `eval/out/<name>.json`, prints the PASS/FAIL table, `--dry-run` validates the expected file, rows it creates are deleted unless `--keep`, transcript refs in `eval/transcripts/` (annotations stripped before WER); live table on the camera video: (a) INFO no reference, (b) FAIL as expected (0 camera-motion events, keyframe-only review), (c) FAIL (all 8 findings have `evidence: {}` — P3.3 A1), (d) PASS −16.4 LUFS / LRA 7.7 LU / true peak 0.2 dBTP, (e) PASS; real YAMNet (tensorflow-cpu 2.21.0 + tensorflow-hub 0.16.1, lazy singleton, 0.48 s hop, notebook thresholds, `detector_degraded` instead of an energy fallback) and EBU R128 loudness (`lufs_integrated`/`lra`/`true_peak_dbtp`, "not measured" on failure); backend 181 passed/1 skipped, frontend 48 passed, ruff clean, build OK; `smoke_music.py` on jade_roller_music_sample.wav: detector 1 segment 0–12 s (0.63), ACRCloud + SongFinder skipped (ACRCLOUD_ACCESS_KEY/SECRET and RAPIDAPI_KEY are empty in backend/.env), overall unknown.
- 2026-11-02 — P3.2 (not ticked) — whole-video Gemini: Files API upload (ACTIVE wait, 120 s timeout, deleted in a finally), `call_gemini(video=)`, dedicated `agents/video_events.py` + prompt, all four vision agents on `video=`, `video_events` in the report + Analyzer timeline, evidence frame per finding timestamp, `agents/visual.py` invalid-shape guard (warning + degraded), harness `--models`/`--list-models`; backend 213 passed/1 skipped, frontend 51 passed, ruff clean, build OK; live: (b) FAIL after 3 prompt iterations (Gemini returns transitions/overlays but 0 camera-motion events at default sampling and at GEMINI_VIDEO_FPS=4), (c)/(d)/(e) PASS; jade_roller completed $0.0798 (classification $0.0118, vision_events $0.0405, qc_judge $0.0158, intelligence $0.0117) vs $0.18 in P2.1; Files API empty after every job; model comparison on the same prompt: 3.1 Pro 0/3 ($0.0987), 3.8 Flash 0/3 ($0.0202), 4 Argon 3/3 mean 0.40 s max 1.10 s ($0.0206, cost table has no price for Argon) — default model unchanged.
- 2026-11-02 — P3.2 OpenCV gate (measurement only, no pipeline wiring) — `eval/opencv_camera_check.py` (OpenCV only, no Gemini/DB) + `preprocessor/opencv_motion.py` fix: 5-frame cumulative scale window, 6% report threshold, cut test now MAD spike + low RANSAC inliers (0.6), 0.25 s transition quiet window, per-frame smoothness gate, 0.13 s zoom / 0.2 s pan minimum; verdict PARTIAL — detect 2/3 (zoom_in 0.57-0.70 s err 0.07 s, zoom_out 13.83-13.97 s err 0.13 s; zoom_in_2 11.5-12.0 s has no affine scale signal because the framing changes across the cut at 12.03 s), must_not FAILED 0/7, 49.4 s (41.8 s per minute of video); other videos: blur heavy 1 pan 6.59-6.80 s (11.2 s), jade_roller none (33.3 s), full edited 4 intervals 1.4-3.3 s (102.4 s); 4 synthetic tests (static / 0.3 s zoom / pan / hard cut) added to `tests/test_opencv_motion.py`; backend 217 passed/1 skipped, ruff clean.
- 2026-11-02 — P3.2 (ticked) — integration: OpenCV now owns camera motion and runs in a background thread (`MotionAnalysisTask`) overlapped with the upload + Gemini stages; Gemini owns transitions/effects and confirms camera events (`merge_video_events`: `source`, `confirmed_by`, `unconfirmed_by_opencv`, OpenCV timing kept, OpenCV events >50% inside an editorial transition dropped with a warning, `opencv_motion_failure` on failure); events pass moved to its own stage (`GEMINI_MODEL_EVENTS` -> `GEMINI_MODEL_VISION` -> `GEMINI_MODEL`, default unchanged); official prices added for gemini-4-argon ($2.00/$10.00 per 1M, promo to 2026-11-30, then $4/$20) and gemini-3.8-flash ($0.75/$3.75, promo to 2026-12-31) with token counts in the usage log and "price unverified" instead of a fake $0.0000; fail closed — any `*_failure` warning (plus `degraded_snapshots_only` / `detector_degraded` / `video_events_failure`) sets the report to "degraded", persisted in the new `reports.status` column (schema section 13, applied + verified) and shown in the Analyzer banner, and the daemon no longer fails a degraded job; transient Gemini errors (429/500/503) retry 3 times with 2 s then 6 s backoff and the classification failure logs exception class + HTTP status only; events-model comparison (final code, harness `--models/--repeat`): 4 Argon 3/3 detect, 0/7 must_not, 2/2 report_only, mean 0.10 s max 0.20 s, 8131/1945-2064 tokens, $0.0357-0.0369, 207-306 s vs 3.1 Pro 3/3 but 1/7 must_not FAIL, mean 0.43 s max 1.10 s, 37430/2842 tokens, $0.1090 (its row also covers the other vision calls, same model); live golden: (a) INFO, (b) PASS (zoom_in 0.6 s / 11.7 s unconfirmed / zoom_out 13.8 s, 7/7 transitions clean, both report_only found), (c) PASS, (d) PASS -16.4 LUFS, (e) PASS status=degraded after a real qc_judge audio failure; wall clock 249.6 s with the OpenCV thread 159.7 s fully overlapped (jade_roller 186.8 s, OpenCV 115.3 s overlapped); jade_roller $0.0808 (classification $0.0118, vision_events $0.0414 = Argon events $0.0280 + visual review $0.0133, qc_judge $0.0161, intelligence $0.0116); Files API 0 files after both jobs; backend 235 passed/1 skipped, frontend 51 passed, ruff clean, build OK.
- 2026-11-02 — P3.3 Part A (measurement only, not ticked) — harness `eval/run_golden.py` now loops all four golden videos (`--video`, `--repeat`, `--opencv-alone`, `--no-frontend`) and prints A1-A8 per video plus the blur table and the A4 accounting; `golden_expected.json` gained blur heavy / jade_roller / full edited with ffprobe duration only and empty events (nothing invented); instrumentation is log-only (`Files API upload: seconds=`, `Supabase writes: seconds=`, `opencv_cpu=`, exception class + HTTP status on audio/brand/vision/upload failures, rate-limit/quota/backoff lines in `agents/base.py`); live run of all four: 19 FAIL / 10 INFO — A5 fails on 5 of 6 agents (visual's `visual_response_invalid_shape` is not a degrading warning; audio/brand/classifier return silently on a wrong shape; narrative invents confidence 0.8), A1 fails 3 videos (findings with no evidence and no timestamp that do not say "unknown"), A2 fails full edited ("Missing CTA text" at 110.0 s in a 73.4 s video), A4 fails 2 videos (unreconciled "Missing CTA Text" vs narrative cta_type), A6 fails jade_roller ("Price and product mismatch" naming a rules.json product), A8 fails all four (no per-stage model, no prompt version, no stage timings); qc_judge:audio failed with a TypeError (not a rate limit: 0 retry lines, 1 Gemini key) because `timestamps_unreliable` leaves segment start/end None and `review_audio` formats them with `:.1f`; OpenCV 52.1 s alone vs 153.0 s in the job on the camera video (CPU 119.0 vs 259.0 s) but 81.5 vs 81.8 s on full edited; costs $0.1009 / $0.0414 / $0.0778 / $0.1157; backend 250 passed/1 skipped (15 new harness tests), ruff clean, frontend 50 passed.
- 2026-11-02 — P3.3 Part B1 (not ticked) — data only for A9: `golden_expected.json` has a `blur` note for blur heavy ("blurry start to end, a real defect that must be reported") and full edited ("the blur at 0.0 s is an intentional Gaussian Blur Transition, not a defect", no times recorded), camera movement and jade_roller have none, and the harness prints one A9 row per video (blur heavy PASS only with a blur/focus finding, full edited PASS only without a Must-Fix one, else INFO); fixes: `review_audio` formats null segment times as "?" instead of crashing, audio/brand/classifier/visual/narrative/judge now warn `*_invalid_shape` on a wrong-shape answer (`_is_degrading_warning` also matches `_invalid_shape`, `visual_response_invalid_shape` added to `DEGRADING_WARNING_TYPES`) so the job goes "degraded" and no confidence is invented (classifier default kept only when flagged, narrative 0.8 removed), evidence post-processing nulls a timestamp outside 0..duration or with no frame and no covering transcript segment (`evidence.status` "unknown" + `evidence_unknown` warning, no invented evidence for absence findings) and reportMapping/the Analyzer page show "unknown", and `merge_video_events` drops an unconfirmed Gemini camera_motion event longer than 2.0 s or >50% inside a Gemini editorial transition with a `gemini_event_dropped` warning (zoom_in_2 kept); live: camera video 3x detect 2/3 (zoom_in_2 11.5-12.0 s MISSING in all 3 runs — the known OpenCV limitation, no threshold touched), must_not 7/7 clean in all 3 runs, one live `gemini_event_dropped` (handheld_shake 0.00-6.00 s) and one live `classifier_response_invalid_shape` (job degraded); all four videos: A1/A2/A5 PASS everywhere, A9 blur heavy PASS (found "Blurry foreground action") / full edited PASS (no blur/focus finding) / others INFO, still open: A4 CTA (4/4), A8 audit trail (4/4), A6 jade_roller, (b) zoom_in_2; backend 275 passed/1 skipped, ruff clean, frontend 51 passed, next build OK, cost $0.3327 (4 videos) + $0.3174 (3 camera runs).
- 2026-11-02 — P3.3 Part B2 (not ticked) — A8: the report saves `artifacts.audit` = `{started_at, finished_at, git (short hash), stages{stage: {model, prompt_version, seconds, status}}}`, where the model comes from the existing `log_usage` ledger path (no second ledger), `prompt_version` = first 8 hex of sha256(prompt text actually sent) and `seconds` from the existing `StageRunner` timing (`status` ok/degraded/failed from the stage result + its degrading warnings); exposed through `reportMapping.mapRunAudit` and one collapsed "Run details" block on the Analyzer page, and `check_a8_audit_trail` now reads the audit object (FIX: a saved empty warnings list is no longer treated as a missing array); A4: one `cta_verdict` = `{verdict present|missing|unclear, sources[{source, polarity, evidence_id}], conflict, confidence}` reconciled after the intelligence stage (sources agree → that verdict + the lowest confidence they report; disagree → `unclear` + `conflict` + the label `low`; no sources → `unclear`, null confidence; an `evidence_id` is only copied from a real evidence frame), `apply_cta_severity_guard` keeps a Must-Fix "missing CTA" only when the verdict is `missing` without conflict and otherwise drops it one level with `needs_human_check` + the conflict stated in its text, and the verdict is shown next to the CTA finding on the Analyzer page; A6: `rules_lookup.normalise_product_name` (lowercase, strip all non-alphanumerics) so all 32 probe variants resolve, and the brand agent now calls `find_product_rules` and drops a "wrong product" finding that names a rules.json product in any spelling (a genuinely different product still produces the finding); classifier logs the JSON type + first 200 characters of a bad response and retries the classification once on a wrong shape only (never on an error); live camera video (one run): (b) PASS 3/3 detect (zoom_in_2 11.7 s found with gemini-4-argon) + must_not 7/7 clean, A4 PASS (verdict `unclear`, confidence `low`, "Missing CTA Text" MUST_FIX→RECOMMENDED), A6 32/32, A8 PASS with `vision_events=gemini-4-argon`, $0.1066 / 184.2 s; all four videos $0.3652 — only A9 blur heavy still FAILs (expected baseline, blur logic untouched); backend 303 passed/1 skipped, ruff clean, frontend 53 passed, build OK.
- 2026-11-02 — P3.3 Part C (A9, STOPPED AT THE GATE, not ticked; no code changed) — branch `p3-3-c` cut from `p3-3-b2` (`main` is still 18 commits behind, `p3-3-b2` not merged); STEP 1 measure: `ConsensusJudge.adjudicate(category, deterministic_label, deterministic_metric, threshold, semantic_label, semantic_reasoning, judge_call_fn)` is a per-interval static helper returning `ConsensusVerdict{final_label, confidence, adjudication_type, reasoning, is_defect, evidence}`, free when the labels agree and one Gemini judge call when they differ; OpenCV `soft_focus` coverage (soft seconds / duration) = blur heavy 0.25 s → 0.014 (0.000 after excluding ±0.6 s editorial-transition windows + first/last second), camera movement 3.27 s → 0.046 (0.020), jade_roller 3.52 s → 0.067 (0.028), full edited 1.13 s → 0.015 (0.003); keyframe Laplacian variance below 60 / below 100 = blur heavy 6/7 / 6/7, camera movement 12/25 / 16/25, jade_roller 0/19 / 1/19, full edited 6/26 / 10/26; the same blurred frame scores 42 at full resolution but 106 after the analyzer's 640-px resize (threshold 50), so the interval detector never sees blur heavy; blur heavy ×3 ($0.1046, A9 FAIL 3/3, 0 blur/focus findings in all three runs — findings were "Missing logo watermark", "Missing CTA Text", "Price/Product Not Verifiable"); GATE FAILED (blur heavy 0.014 < 0.6, and at keyframe resolution camera movement is 0.48 ≥ 0.3), so ConsensusJudge stays unwired, no threshold was invented, no OpenCV motion logic touched; ruff clean, backend 303 passed/1 skipped, `eval/run_golden.py --dry-run` OK.
- 2026-11-03 — P3.3 Part C2 (A9 focus probe, STOPPED AT THE GATE, not ticked; no production code changed) — branch `p3-3-c2` cut from `p3-3-c` (`p3-3-c` is not merged, `main` is still behind); STEP 1 `eval/focus_probe.py` runs only `agents.visual.review_visual` (same call path and whole-video input as the pipeline, `known_events=None`) on the four golden videos with a prompt built in memory (the production prompt is never written), uploads each video once and reuses the file for the repeats, deletes it in a `finally` and lists the Files API at the end (0 files left every time), 3 runs per video, 1 smoke run each for prod/A/B first; VARIANT A (explicit "Video out of focus" check replacing the blur bullet) TABLE: blur heavy 1/3, camera movement 1/3 Must-Fix, jade_roller 1/3, full edited 1/3 → GATE FAIL; VARIANT B (required `focus_assessment` field: `soft_throughout` → one Must-Fix finding, `partly_soft` ranges > 2 s → Recommended, malformed → `visual_focus_assessment_invalid_shape` + degraded; implemented in `agents/visual.py` for the probe only and then REVERTED) TABLE: blur heavy 2/3 (both hits are "Obscured products" findings, not focus findings), camera movement 0/3, jade_roller 0/3, full edited 0/3 → GATE FAIL on blur heavy (needs 3/3); gemini-3.1-pro-preview does not call the blur-heavy footage out of focus even when asked directly in a required field, so no prompt or code change was kept, ConsensusJudge stays unwired, no threshold was invented and no other check was touched; probe cost $0.1409 (A) + $0.1470 (B) + $0.0139 (3 smoke runs); ruff clean, backend 303 passed/1 skipped, `eval/run_golden.py --dry-run` OK, the live golden harness was not re-run because nothing in the pipeline changed.
- 2026-11-03 — P3.3 Part C3 (A9 focus probe, FINAL attempt, STOPPED AT THE GATE, not ticked; production prompt unchanged) — branch `p3-3-c3` cut from `p3-3-c2` (`p3-3-c2` is not merged, `main` is still behind); STEP 1 `eval/focus_probe.py` gained variant C (the blur bullet replaced by the sustained foreground-blur check: the product or the subject blurred/out of focus or hidden behind a blurred foreground object for 3 s or more, or most of the video → one finding "Product out of focus or obscured", with explicit exclusions for short blur, transitions and overlays) and `--model` (variant D = the same prompt with GEMINI_MODEL_VISION=gemini-4-argon for that process only, `.env` untouched); a finding counts only when its text matches blur|focus|obscur|blocked AND its own start/end span >= 3 s (`run_golden.sustained_blur_findings`, shared with the harness so there is no second implementation) and on blur heavy it must overlap 0-15 s; 3 runs per video, 4 videos, each video uploaded once and reused, file deleted in a finally, Files API empty at the end of both runs; VARIANT C (gemini-3.1-pro-preview) TABLE: blur heavy 3/3 (0-4 s, "a bag containing products in the foreground is significantly blurred"), camera movement 2/3 Must-Fix (10-21 s, 11-21 s), jade_roller 3/3 Must-Fix (2-6 s, 7-13 s), full edited 1/3 Must-Fix (6-30 s) → GATE FAIL; VARIANT D (gemini-4-argon) TABLE: blur heavy 3/3 (0.0-15.0 s, "products inside a translucent shopping bag in the foreground are completely out of focus"), camera movement 0/3, jade_roller 3/3 Must-Fix (7-13 s, "the Palmer's Skin Therapy Oil bottle held up to the camera is out of focus"), full edited 0/3 → GATE FAIL on jade_roller; the prompt now reports the human ground truth on blur heavy in every run but the same instruction also fires on clips the human review passed, so no prompt or model change was kept, ConsensusJudge stays unwired, no threshold was invented and no other check was touched; STEP 3b A9 uses the probe predicate — blur heavy PASS only with such a finding overlapping 0-15 s, else KNOWN LIMIT (counted as INFO, not FAIL, with the probe numbers and "human review needed"), full edited keeps the strict no-Must-Fix rule, camera movement and jade_roller stay INFO (no expectation recorded); `golden_expected.json` blur heavy note reworded to the human wording, one predicate test added and the two A9 tests rewritten; probe cost $0.1428 (C) + $0.1669 (D); ruff clean, backend 305 passed/1 skipped, `eval/run_golden.py --dry-run` OK; STEP 4 live harness over all four golden videos once (no --video, frontend tests included), cost $0.3265 total (camera movement $0.1000, blur heavy $0.0337, jade_roller $0.0825, full edited $0.1103): no FAIL row anywhere — camera movement 13 PASS / 3 INFO, blur heavy 13 PASS / 2 INFO / 1 KNOWN LIMIT, jade_roller 13 PASS / 3 INFO, full edited 14 PASS / 2 INFO, "All checks passed (11 INFO/KNOWN LIMIT row(s))"; check (b) on the camera video still PASS (zoom_in_1 0.6s, zoom_in_2 11.4s, zoom_out_1 13.8s — 0.1 s error each — and must_not_be_camera_motion 7/7 clean); A9 rows: blur heavy KNOWN LIMIT (that live run reported 0 blur/focus findings), full edited PASS (2 RECOMMENDED "Product blurred during overlay"), camera movement and jade_roller INFO; A3 blur measurement on blur heavy median 40.4 (min 22.2) vs jade_roller 542.8 confirms the whole-frame measure cannot see the foreground blur; P3.3 stays unticked pending the user's review of one full report.
- 2026-11-03 — P3.4 (no findings, no Must-Fix, not a phase, pre-Phase-4) — new `preprocessor/video_quality.py` (ffprobe + OpenCV + numpy, no AI): seven metrics over 10 evenly spaced 1 s windows — bitrate bppf, 8th-column/row block-edge ratio, soft-footage coverage (2 fps native grey Laplacian variance, per-second median < 50, runs >= 3 s; cuts 0.70/0.25 calibrated on the four clips), 16x16 flat-block noise, clipped-pixel exposure, repeated-frame ratio in moving windows, optical-flow shake (measured only) — and it never raises (a failed metric keeps value null and detail "not measured"); `QualityAnalysisTask` runs it in a background thread next to OpenCV, is joined before reporting, saves `artifacts.quality` plus an audit row with model null / no prompt version, and a `quality_unavailable` warning that does NOT degrade the report; the Analyzer has one collapsed "Technical quality" card (value+unit, rating badge, "measured" when the rating is null) fed by `mapQuality`; harness check A10 (7 metric ids, finite-or-null values, bppf within 0.0005 of the ffprobe formula); golden table bppf 0.02483/0.0261/0.02439/0.0283, block ratio 1.028-1.064, noise 0.48/1.85/1.26/1.34, blown 0.00-0.41%, crushed 0.00-0.74%, soft coverage 0.817 blur heavy (15 s, longest run 11 s) / 0.366 camera movement / 0 full edited / jade_roller not rated (576 px) — all inside the prototype references, the largest gap is camera movement 0.366 vs 0.43 (same knife-edge around the 50 threshold); live blur heavy: 7 rows in 31.4 s overlapped, A10 PASS with bppf measured = the ffprobe formula, no FAIL, job 154.0 s vs 149 s before, cost $0.0357 (tests: 322 backend passed/1 skipped, 55 frontend passed, ruff clean, next build OK).
- 2026-11-03 — P4.1 (NOT ticked, awaiting the user's review of the two pages) — branch `p4-1-scrape` cut from `p3-4-quality` because `p3-4-quality` is not merged (`main` is 28 commits behind); key names in `backend/.env`: `APIFY_API_TOKEN_INSTAGRAM` and `APIFY_API_TOKEN_TIKTOK` set, `APIFY_API_TOKEN_YOUTUBE`, `APIFY_API_TOKEN_META_ADS`, `APIFY_API_TOKEN_TIKTOK_ADS`, `APIFY_API_TOKEN_RESERVE_1/2` and `YOUTUBE_API_KEY` empty, no saved keys in `settings`; accounts: instagram 5, tiktok 2, youtube 0, own accounts 0; `competitors/ingest_competitor.py` gained `--dry-run` (prints per-account planned post/ad counts plus key NAMES and set/empty, calls no actor and writes nothing) with `tests/test_ingest_competitor_dry_run.py` (10 tests); three ingest defects found and fixed while smoke-testing — an empty `post_date`/`posted_at` string rejected by DATE/TIMESTAMPTZ now becomes NULL, URL-less profile items are skipped instead of stored as posts, and Apify provider error rows ("Page Not Found • Instagram", "Empty or private data for provided input") are no longer normalized into posts — each with a test in `tests/test_phase13_ads_and_youtube.py`; live smoke (`--n 3`): instagram beautyharbour.lk error then success 0 posts (actor returns only a provider error row), tiktok janetsl 0 posts ("No videos to scrape"), tiktok spaceylon 0 posts (same); ads smoke error on both platforms — exact message "No Apify token configured for workload: meta_ads. Check Settings -> API Keys." / "... tiktok_ads ..."; seed (`--n 10`, 3-account cap): instagram hibeauty.lk 10 posts (2026-09-28..2026-10-31, 100% posted_at/caption/views/post_url, 0 duplicate ids and 0 duplicate urls, 3 rows with likes=-1 from hidden likes), instagram essential.lk 0 posts ("Empty or private data for provided input"), tiktok not seeded (both accounts return no videos), beautyharbour.lk skipped in the seed (already snapshotted today, kept its smoke result) → `competitor_posts` 10, `competitor_ads` 0, `competitor_account_snapshots` 5; ads dedup (unique `platform,ad_archive_id`, `last_seen_at` moves, `id`/`captured_at` untouched) proven by a mocked two-scrape test only because the ad-library tokens are empty; dashboard route tables videos 4, findings 24, reports 4, competitor_posts 10 (tests: 336 backend passed/1 skipped, ruff clean, `run_golden.py --dry-run` OK, frontend unchanged so not run).
- 2026-11-03 — P4.3 (NOT ticked, awaiting the user's own Sinhala check on an exported PDF) — branch `p4-3-history` cut from `p4-1-scrape` because `p4-1-scrape` is not merged (`main` is still behind); `reports.pdf_key TEXT` appended to `supabase_schema.sql` and applied to the real Supabase with `db.init_db --apply` (`--verify` PASS); `export/export_pdf.py` gained `build_pdf_sections`/`render_pdf`/`build_report_pdf` (fpdf2 2.8.8 + uharfbuzz 0.57.0 shaping, OFL Noto Sans + Noto Sans Sinhala under `backend/assets/fonts/` embedded with the Sinhala font as the per-run fallback, Regular only, no bold variant) rendering header/status, a DEGRADED banner with the warning types, findings with severity + timestamp or "unknown" + evidence frame/segment ids, the CTA verdict, the Technical quality table, video events (max 30 rows), transcript (first 40 segments), Run details (model/prompt_version/seconds per stage) and the job cost; the worker renders and uploads `reports/<video_id>.pdf` through `storage.s3` before the report insert and stores the key, a failure adds only a `pdf_unavailable` warning (never a *_failure type, never fails or degrades the job), and the cost is the `usage_events` sum with the in-process CostRouter total as the single-video fallback; CLI `python -m export.export_pdf --video-id <id>` or `--report-json <file>` plus `--out`; frontend: Analyzer History list (one new list route `/api/analyze/history`; a row opens the existing report route), an `Export PDF` button on the new `/api/analyze/[jobId]/report/pdf` route (presigned GET, 409 "PDF not generated" when `pdf_key` is NULL), Settings Costs tab from the new `/api/settings/costs` route (today, this month, DAILY_BUDGET_USD, budget-reached state, per-video table, no chart library); live blur heavy (`--keep`): every harness check PASS with 4 INFO/KNOWN LIMIT, cost $0.0357, report row `pdf_key` = `reports/592fcaef-….pdf` with a 28,389-byte `application/pdf` object in storage, History returns that row (pdf=true, status completed), Costs shows today/month $0.0000 because `usage_events` is empty — the harness runs with a non-UUID `single-<epoch>` job id so it cannot write there (documented at `eval/run_golden.py:1940`), only a frontend job does; two PDFs for the Sinhala check: `cosmetics-video-qc/eval/out/p43_blur_heavy.pdf` (28,389 B, downloaded from storage) and `cosmetics-video-qc/eval/out/p43_camera_movement.pdf` (40,745 B, CLI on the saved camera-movement report JSON) — both embed NotoSansSinhala, no visual claim made; backend 349 passed/1 skipped, ruff clean, frontend 71 passed, next build OK, `run_golden --dry-run` OK.
- 2026-11-03 — P4.4 CLEANUP (no AI/prompt changes; not ticked, awaiting the user's own Sinhala check on `eval/out/p44_sinhala_sample.pdf`) — branch `p4-4-cleanup` cut from `p4-3-history` because `p4-3-history` is not merged; Part 1 competitors: `POST /api/settings/competitors` is upsert-only (no deletes) with a new `DELETE /api/settings/competitors/[id]`, the Settings page saves each row debounced with a per-row saved/error state, Import upserts immediately and re-reads (`Saved N competitors` or the exact error), the Save button no longer posts competitors, and `python -m db.manage_competitors --export/--import <file.json>` round-trips the UI JSON (upsert-only, canonical URLs, 6 tests + 12 frontend tests); Part 2 `.env.example`: both files rewritten with grouped one-line comments and placeholder-only values for every name the code reads (Supabase, Gemini incl. GEMINI_MODEL_EVENTS and the 5-slot pool, Apify per-workload slots + YOUTUBE_API_KEY, S3/Tigris, ACRCloud/RapidAPI/Face++, DAILY_BUDGET_USD, worker timeouts, admin key, tests-only) guarded by `tests/test_env_example_complete.py` (4 tests, small documented ignore list NODE_ENV/VERCEL); Part 3 own accounts: `ingest --all`, `competitors/scheduler`, `scrapers/scheduler` and `run_scraper` skip the brand's own accounts and call no scraper for them (`scrapers/config.py` `is_own_account`/`own_account_handles`, run row status `skipped`, 9 tests), no table or column dropped, no own-account UI existed in Settings or the Dashboard to hide, P4.1 text updated (own accounts are NOT scraped); Part 4 PDF: issues only — title, file name, date `YYYY-MM-DD HH:MM`, `Issues found (N)` (severity label, time range when known, one-sentence description) or `No issues found.`, and a plain-words notice only when degraded; transcript, events, camera movement, CTA verdict, technical quality, run details and job cost removed; the whole document now uses ONE font covering Latin and Sinhala (Abhaya Libre variable TTF + OFL from the official mooniak/abhaya-libre-font v2.000 release, `backend/assets/fonts/AbhayaLibre-Variable.ttf`, shaping on, no fallback font) and `eval/out/p44_sinhala_sample.pdf` (3 issues, 2 quoting Sinhala) is generated for the user to judge.
- 2026-11-04 — P5 ISSUES Part 1 follow-up fixes (no new features; Part 2 not started; not ticked) — (1) one shared verdict helper `verdictDisplay`/`verdictTone` in `frontend/src/lib/reportMapping.js`: READY → "Ready" green check, STRATEGIC_REVIEW → "Checks suggested" amber, NEEDS_FIXES → "Needs fixes" red, anything else neutral grey with its raw text (a missing verdict is never a pass), used by the Analyzer verdict card, the Dashboard recent reports and the new History VERDICT column (`mapHistoryRow.verdictView`); stored values unchanged; (2) `true_peak_headroom` `enabled:false` with its threshold and comment kept, the measurement stays in the Analyzer details (`mapAudioTruePeak` → "… dBTP true peak" next to LOUDNESS) and `eval/qc_defect_eval.py` prints `TRUE PEAK (dBTP)` for the four clean videos: camera movement +0.2, blur heavy +1.8, jade_roller +3.8, full edited +1.6 dBTP; resolution min_width 720 and loudness −17..−11 unchanged; (3) `brightness_flicker` removed everywhere (detector, defaults, threshold entry → `removed_checks` note, injected clip, tests) while `stray_frame` stays disabled and `focus_hunting` stays measure-only `enabled:false`; (4) one trusted boundary: `QCIssue` is a frozen dataclass owned by `preprocessor/qc_checks.py`, `run_qc_checks` returns QCIssue only, and `assemble_issues` is the ONLY place that checks that type identity — at the qc_checks boundary it accepts QCIssue instances only (a plain dict with `source="qc_check"` is dropped), validates registered+enabled `check_id` and measured evidence, then serializes to plain dicts; report, PDF, history and Analyzer hold plain dicts only and a JSON round-trip still shows the issue (a saved issue is never a QCIssue again); the second `assemble_issues` call in `_run_qc_judge` and the `judge_issue_dropped` path are gone and no agent/intelligence/prediction/judge/Gemini dict can enter the candidate list; (5) judge contract: `evaluate_qc_report(issues)` returns ONLY `{verdict, must_fix_count, check_count}` (no findings key), rule must_fix>0 → NEEDS_FIXES, else check_count>0 → STRATEGIC_REVIEW, else READY; it never rewrites a title/description/severity/evidence and the report's issues are the approved issues untouched; A5 now probes the judge contract instead of a mocked malformed answer; tests (a) fake qc_check dict dropped at the gate, (b) a real QCIssue from run_qc_checks accepted, (c) an accepted issue survives a JSON round-trip in the report, PDF, history counts and Analyzer mapping, (d) agent/intelligence/prediction/judge fakes never become issues, (e) the judge result has no findings key; rule 13 gate: ruff clean, 450 backend passed/1 skipped, 97 frontend passed, `npm run build` compiled, `eval/run_golden.py --dry-run` OK.
- 2026-11-04 — P5 ISSUES Part 1 (automatic issues only; not ticked: Part 2 not started) — branch `p5-issues` cut from `p4-4-cleanup` because `p4-4-cleanup` is not merged; the Issues list now has ONE producer: `preprocessor/qc_checks.run_qc_checks` (12 checks + 4 listed-but-disabled `copyright_music`/`price`/`cta`/`logo`, thresholds in `backend/qc_thresholds.json`) → `preprocessor/issue_gate.assemble_issues` (only `source="qc_check"`, registered+enabled, `evidence.status="measured"`; everything else dropped with the non-degrading `issue_dropped_unregistered`) → the judge, which may output only verdict/counts (any other finding it returns is dropped with `judge_issue_dropped`); `_process_job_inner` joins the quality thread ONCE before the new `qc_checks` stage (seconds accounted once, `artifacts.quality` kept) and the report builder, PDF and history Must-Fix count read the issues through the same gate; `QC_AI_FINDINGS` (default `off`, in both `.env.example`) stops the brand/audio/visual agents being called at all (classification, whole-video events, transcript, intelligence, prediction and the verdict unchanged) and A3/A4/A6/A9 report INFO "AI finders off"; the CTA card shows only next to a CTA finding; labels are display-only (must_fix→FIX, recommended→CHECK, strategic hidden, "No actionable QC issues detected." in the Analyzer and the PDF); defect injection `eval/make_defect_clips.py` + `eval/qc_defect_eval.py` (no Gemini) found 10/10 injected defects with the right check id and time (≤0.5 s) and 0/4 controls fired, clean videos: camera movement 0 issues, blur heavy true_peak/loudness/sustained_soft (0.817), jade_roller true_peak/loudness/resolution (576 px), full edited true_peak, clipping 0 events per channel on all four at 44.1 kHz; candidate detectors measure-only/disabled (stray_frame 0 clean firings but missed its injected A-B-A frame after 2 iterations, brightness_flicker 17 clean firings so NOT eligible, focus_hunting 0 clean firings and found its injection); `eval/ground_truth/issues_expected.json` (4 videos, empty lists) + harness A11; tests 447 backend passed/1 skipped, 89 frontend passed, ruff clean, build OK, `run_golden --dry-run` OK; live blur heavy $0.0244 and jade_roller $0.0561 ($0.0805 total) with (b)/A1/A2/A5/A7/A8/A10/A11 all PASS and `stage qc_checks: 1.0s/1.3s` before `stage qc_judge: 0.1s` with the judge counting the 3 issues.
- 2026-11-04 — P5 ISSUES Part 1 CLEANUP (provenance + no later rewriting; no new features; Part 2 not started; not ticked) — (1) `QCIssue` has no configurable `source` field any more: `preprocessor/qc_checks.py` owns the constant `QC_SOURCE = "qc_check"` and `as_issue()` always writes it, so a caller cannot claim another provenance (`issue_gate` imports that constant instead of keeping a second copy); the qc_checks boundary now checks the EXACT type (`type(issue) is QCIssue`), so a subclass with identical fields is dropped like a plain dict; (2) the live `apply_cta_severity_guard()` call in `_process_job_inner` and the `must_fix_count` / `prediction_unlocked` recompute that depended on it are gone, `job_artifacts["cta_verdict"]` is METADATA ONLY, and the function plus its `CTA_SEVERITY_LEVELS` ladder were removed (nothing else used them); `_attach_evidence_frames` now leaves a gate-approved QC issue completely untouched (no frame attached, no timestamp nulled, no evidence status rewritten), so after the gate no stage can change an issue's severity, description, evidence or human-check status; removed as obsolete with the function: `test_a_must_fix_missing_cta_finding_is_lowered_when_the_sources_disagree`, `test_a_must_fix_missing_cta_finding_stays_when_the_sources_agree_it_is_missing`, `test_the_guard_is_idempotent_and_leaves_other_findings_alone` (they asserted the rewrite itself); new regression tests: a subclass of `QCIssue` is dropped, `QCIssue(..., source="agent")` raises TypeError and a hand-built dict with source "agent" is dropped, every issue the gate accepts is still in `approved_issues()` after a JSON round-trip (same order, same values), the module has no guard left, and the full flow (`qc_checks` → `qc_judge` → `reporting`, run for real with a narrative that disagrees on the CTA and a frame available) leaves the approved issue byte-identical to what the gate produced; rule 13 gate: `ruff check --config ruff.toml backend scripts eval` clean, 452 backend passed/1 skipped, frontend untouched (no test/build needed), `python eval/run_golden.py --dry-run` OK.
- 2026-11-04 — P5 TEXT Part 2 (on-screen text; Gemini as a sensor; branch `p5-text` cut from `p5-issues` because `p5-issues` is not merged into `main`) — STEP 0: `backend/brand_catalog.txt` (91 entries) and `backend/term_catalog.txt` (82) committed exactly as provided (no scraper, no importer, never edited), `qc_thresholds.json` gained `allowed_contacts` (websites cosmetics.lk; phones 0112818191 / 0766268658; watermark names capcut/tiktok/inshot/kinemaster/vn/canva/created with) plus six text check entries (text_cutoff, spelling_catalog, contact_mismatch, watermark enabled; text_too_small and safe_zone disabled with comments) while every Part 1 check and threshold stays exactly as committed, and `GEMINI_MODEL_OCR` is listed in both `.env.example` files; STEP 1: `preprocessor/ocr_facts.py` (stills at 2/s, max 1080 px; a still is kept only when the 64 px thumbnail changed or 2 s passed, max 40; every kept frame carries its span up to 2 s; one structured Gemini call per kept frame through a pool of 5, `STAGE_MODEL_ENV["ocr"] = GEMINI_MODEL_OCR` falling back to GEMINI_MODEL; strict validation keeps `raw_text` character for character and normalises `box_2d` from 0-1000 / 0-1 / pixels; malformed output fails closed with `ocr_invalid_shape` / `ocr_failure`, no facts, the text checks skipped and the job continuing; model, prompt_version (hash of `prompts/ocr_prompt.txt`), seconds, tokens and cost recorded; `call_gemini` gained an optional `response_schema` (JSON-only fallback if a model rejects it) and `usage_out`; `OcrFactsTask` runs in the background and `_process_job_inner` joins it before `run_qc_checks` into `artifacts["ocr"]` with an `ocr` audit row, and `_StageAudit` now binds the stage per thread so a background sensor cannot change another stage's prompt_version); STEP 2: `qc_checks.py` gained the 6-step normalisation (matching only — `raw_text` is never modified), ONE matcher over both catalogues (brand must_fix, term recommended; exact / no-space / listed variant / one common suffix accepted; edit distance 1 for 6-7 letters, 2 for 8+, none under 6; the bundled `data/text_common_words.txt` guard applies to the on-screen window only, so "Roship" can still match "Rosehip"), overlay tracking by box IoU + one-span gap + similar text that keeps every raw_text and uses the most common EXACT reading, persistence (2+ sightings and 2+ frames or 1 s, so a single sighting never fires), and the checks text_cutoff (clipped box within 1.5 % of an edge, video transitions excluded), spelling_catalog, contact_mismatch (phones and URLs; wa.me and api.whatsapp.com compared as phone numbers; +94/0, spaces and dashes normalised), watermark (configured name in one corner of a persistent track), text_too_small (measure only) and safe_zone (disabled, empty zones); a check whose input is empty is unavailable and says so, and every text issue is a QCIssue through the single issue gate; STEP 3: `eval/make_defect_clips.py` gained 6 counted text defects (40 % past the right edge, "Garnnier", "Flfwlass" distance 2, "Roship", a wrong phone on an end-card panel, a "CapCut" corner watermark), 1 measure-only tiny-text clip and 9 controls (text inside the frame, correct spelling and allowed phone, no watermark, a 0.4 s slide-in, "Forming" near "Firming", valid term forms, "Fragrance-Free", "ELF", "SK II") drawn with `NotoSans-Regular.ttf`, with eval-only test catalogues/contacts under `eval/ground_truth/text_test/`, and `eval/ocr_eval.py` runs the OCR stage plus the four text checks only (no full analysis) and prints the per-model ranking table, exactness, frames, seconds, tokens and cost; `issues_expected.json` records the jade_roller known detection gap in its existing `notes` array (no schema change, no trailing-silence check added); STEP 4: `tests/test_ocr_facts.py` (28) and `tests/test_text_checks.py` (44) cover de-duplication/spans, box scales, malformed output, the background task, tracking, one sighting, every spelling case (Garnnier, Flfwlass distance 2, Roship recommended, La Roche Posay, Estee, ELF, SK II, Dr.Althea, a 5-letter entry never fuzzy, an English word near an entry, suffix forms, a listed variant), the six normalisation steps, phone/URL normalisation including the wa.me cases, watermark corners, empty inputs, non-Latin text ignored, and OCR issues as QCIssue through the gate with a JSON round-trip; LIVE STEP 3/5 NOT COMPLETED: the OCR sensor was verified live on clips with both candidate models (structured output accepted, "Garnnier" returned character for character, the defect firing once) and 3 of the 6 injected text defects fired before the run was stopped — a full benchmark needs ~40 min per model because `call_gemini` serialises every request (spec 02) and one 1080 px still costs ~15 s, which does not fit the 900 s single-wait rule; no model was chosen, `.env` was not changed and STEP 5 (blur heavy + camera movement) was not run; rule 13 gate on the committed code: ruff clean, backend suite green, frontend tests and build green, `run_golden --dry-run` OK.
- 2026-11-04 — P4.1 ADS SUB-PHASE A2 (fix, progress engine, button, report; NOT ticked) — STEP 0: the Meta normaliser now reads the keys the actor really sends (`adArchiveId`, `pageId`/`pageName`, `startDate`/`endDate` as unix seconds, `isActive`, `publisherPlatform` as the real lower-cased list, `collationCount`, `snapshot.body.text`, `snapshot.ctaText`/`ctaType`, `snapshot.displayFormat`), promotes `impressionsWithIndex` only when `impressionsText` exists, keeps CTA and format NULL instead of defaulting (no more "Format: Image"), and the advertiser guard compares case/punctuation-insensitively against the name and the saved link slug while still never accepting a different page id; `facebook_page_id` + `verified_at` are written only when ads from the matching page are stored, `--diagnose` explains a guard in one query without storing, and new `db/backfill_ad_cards.py` re-normalised the 15 existing rows from their own `raw_json` (0→15 start_date, 0→15 ad_text, 0→15 cta_text, ids unchanged, second run changes 0 rows, no Apify call). STEP 1: `apify/facebook-pages-scraper` added as the Facebook page-info capture (followers + page likes) and the reserve workload now falls back to `APIFY_API_TOKEN_INSTAGRAM_1/_2`; live Instagram followers arrived (Janet 145, Real Cosmetics 2 489, Spa Ceylon 202 728) while TikTok and Facebook page numbers stay NULL because `APIFY_API_TOKEN_TIKTOK_1/_2` and `APIFY_API_TOKEN_FACEBOOK_PAGES_1` are not in the real `.env`. STEP 2/3: new `competitors/progress.py` (NULL-safe follower deltas, baseline state, new/rotated-out/stopped ads, days running, numeric metric deltas, per-metric ranking with ties and missing-data exclusion, rank movement, stable `facts_hash`). STEP 4: new `intelligence/ads_verdict.py` (one stage `ads_report` call, compact facts only, Pydantic validation, exact competitor ids, no number outside the facts, no progress on baseline, one retry with the reason, one budget doubling on `finish_reason=length`, cache by `facts_hash`, graceful "AI summary unavailable"). STEP 5/6/7: `competitor_check_runs` + `competitor_reports` (RLS, applied + verified), `competitors/check_run.py` (60-minute cooldown constant, force, 3-way parallel capture that never aborts the rest, facts → ranking → verdict → report, cost recorded), the single "Check progress" control on the Ad Intelligence tab (all/single selector, 3 s poll, per-competitor status, report link) replacing the old ad-scan button, `/competitors/report/[id]` and `/competitors/reports`, and `export/competitor_report_pdf.py` (fpdf2 + bundled OFL font, same stored JSON, `[Sinhala text]` for non-Latin excerpts). LIVE: one real check for Janet, Real Cosmetics and Spa Ceylon completed in $0.008152 with a ready report, ranking 1 Real Cosmetics / 2 Janet / 3 Spa Ceylon (all 3 active ads; average days running 62.7 / 31.0 / 26.0), the verdict succeeded on the 8192-token retry (906 in / 11 242 out, cost 0) and the PDF is 7 pages / 27 860 bytes with text on every page; the second check was NOT run (the user runs it a day later to see real change) and a baseline run shows "Baseline recorded; run the check again to see progress" with NULL deltas. Gate: ruff clean, 622 backend passed/1 skipped, 105 frontend passed, build OK, `run_golden --dry-run` OK.
 — branch `p4-1-ads` cut from `p5-text` because `p5-text` is not merged (55 commits ahead of `main`). STEP 1: `config/api_keys.py` now holds ONE key per provider — `GEMINI_KEY` reads `GEMINI_API_KEY_VIDEO` only (`ProviderKey.get_key()` raises `MissingProviderKeyError` naming the variable, no fallback to `GEMINI_API_KEY`/`_1..5`, `reload_key`, rate-limit/quota logging without the key) and `agents/base.py`, `preprocessor/transcribe.py`, `worker/runner.py` use it with the same 3-attempt 429/5xx/quota backoff and per-stage `GEMINI_MODEL_*` overrides (the frozen `eval/` harness keeps working through a documented `GEMINI_POOL` alias; the eval fingerprint hashes only `preprocessor/ocr_facts.py`, `preprocessor/qc_checks.py`, `eval/ocr_eval.py`, the catalogues and the OCR prompt, so the 18 cached per-clip results stay valid); new `intelligence/openrouter_client.py` is the ads/reporting provider (async httpx, bearer `OPENROUTER_API_KEY` with a clear error naming it, `OPENROUTER_MODEL_ADS` default `nvidia/nemotron-3.5-lightning:free`, max_tokens 4096 with a 512 floor, temperature, `reasoning {effort low, exclude true}`, retry 429/5xx with 2/6/15 s, empty content raises with `finish_reason`, `ask_json` strips fences and validates with Pydantic and never sends `response_format` because the model's endpoint reports no `structured_outputs`, text-only messages enforced, one `usage_events` row per call with provider `openrouter`, its own stage tag and the reported cost so a free call is counted at 0 and never blocked); `usage_events` gained a nullable `stage` column; both `.env.example` files and the Settings > API Keys UI list `GEMINI_API_KEY_VIDEO` + `OPENROUTER_API_KEY` (Face++ left untouched by the user's decision). STEP 2: `competitors` gained `profile_url`, `facebook_page_id`, `verified_at` (additive, applied with `db.init_db --apply` + `--verify` PASS) and the `settings.facebook_urls` values are copied into `profile_url` without deleting the old key; links are validated by pattern AND platform on both sides (a TikTok link in the Instagram field is refused with a 400), the handle is derived from the link, `verified_at` is only written after a scrape returned the profile, and the Settings row shows the validation message plus a "Link verified" badge. STEP 3+4 (one commit: one service function, no schedule/route/UI): `competitors/ad_capture.py` `capture_competitor(competitor_id)` uses ONE `capture_id` for every ad and profile row, queries Meta by the verified page link/page id (`startUrls` with an Ad Library URL carrying the country, no keyword search, no `countryCode ALL` — the actor has no such input) and TikTok by `searchTerms`/`source`/`countries`/`maxResults`, drops ads whose page id/name is not the competitor (counted), keeps the latest 3 of up to 10 requested, gives every ad a stable `(platform, ad_archive_id)` id (deterministic `ad_fingerprint` when the actor returns none), stores the whole item in `raw_json` and every numeric field in `metrics` (missing = NULL, never 0, `country_captured` from payload/query only), appends one `competitor_ad_snapshots` row per kept ad per capture and one `competitor_profile_snapshots` row per platform per capture, and returns per-platform status/cost/errors where one platform failing never aborts the others. LIVE: OpenRouter smoke PASS (model `nvidia/nemotron-3.5-lightning:free`, finish_reason `stop`, 23 in / 94 out tokens of which 91 reasoning, cost 0, content non-empty — confirming why max_tokens must not be small); two `capture_competitor` runs on Spa Ceylon wrote 4 profile snapshots (2 captures × instagram+tiktok) but 0 ads, because no competitor has a verified Facebook page link (`profile_url`/`facebook_page_id` NULL for all 7 rows) and the TikTok library actor itself reports "the Ads Library covers EU/EEA/UK only and has no data for LK"; the Instagram/TikTok profile tokens are not in the real `.env`, so followers are NULL (never 0) — OPEN for the user: one verified Facebook page link and `APIFY_API_TOKEN_INSTAGRAM_1`/`APIFY_API_TOKEN_TIKTOK_1` to exercise the ad and follower halves. Gate: ruff clean, 588 backend passed/1 skipped, 101 frontend passed, build OK, `run_golden --dry-run` OK. A2 (button, ranking, verdict, report, schedule) NOT started.















---

## 5b. Inputs the agent needs (confirmations)

| Item | Env name | Status |
|---|---|---|
| Supabase (new project) | `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (backend `.env`); `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (frontend `.env.local`) | Project created; values go into the `.env` files before P1.1 |
| Supabase direct DB | `SUPABASE_DB_URL` in `backend/.env` (Session pooler connection string, password URL-encoded). Used by `python -m db.init_db --apply` (schema changes) and `--verify` (RLS flags, extensions). | User adds before P1.1 step 4 |
| Gemini | `GEMINI_API_KEY` (pool: `GEMINI_API_KEY_1..5`), `GEMINI_MODEL=gemini-3.1-pro-preview` | Have |
| Music | `ACRCLOUD_HOST`, `ACRCLOUD_ACCESS_KEY`, `ACRCLOUD_ACCESS_SECRET`, `RAPIDAPI_KEY` | Have |
| Apify | `APIFY_API_TOKEN_INSTAGRAM`, `APIFY_API_TOKEN_TIKTOK` (+ numbered pool if used) | Have |
| Object storage (Tigris) | `S3_ENDPOINT_URL` (`https://t3.storage.dev`), `S3_REGION` (`auto`), `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`, optional `S3_CORS_ORIGINS` (default `http://localhost:3000`) | Bucket and a bucket-scoped key created by the user before P1.2. Same values in `backend/.env` and `frontend/.env.local`. |
| Sentry | `SENTRY_DSN_BACKEND`, `NEXT_PUBLIC_SENTRY_DSN` | User creates in P5.1 |
| Frontend security | `ADMIN_OVERRIDE_KEY` (guards Settings key changes). `BASIC_AUTH_*` is temporary until P1.2 removes it. | Set before hosting |
| Guardrails | `DAILY_BUDGET_USD` (default 5), `MAX_UPLOAD_MB` (default 300), `FFMPEG_PATH`, `FFPROBE_PATH` | Defaults set in P1/P2 |

All keys from the earlier shared zip must be rotated (P5.1). Use new keys in the new `.env` files from the start where possible.

---

## 6. Phases and agent prompts

### Phase 1 — Foundation

#### P1.1 — Environment, baseline, new Supabase schema

**User does first:** put the three Supabase values into `backend/.env` and `frontend/.env.local` (copy from the `.env.example` files). In `frontend/.env.local` also add temporary `BASIC_AUTH_USERNAME` and `BASIC_AUTH_PASSWORD` (any values): the current app is still behind Basic Auth until P1.2 removes it. Give the agent Supabase MCP access, or let it produce SQL to paste into the SQL editor.

````
Read IMPLEMENTATION_PLAN.md sections 1-4.

GOAL: working local environment (Anaconda environment named MAIN, Python 3.11), green baseline, and a fresh Supabase database from supabase_schema.sql.

STEPS
1. Repo state: run `git status` and `git log --oneline -8` and report them. legacy/ and the old orphan modules (agents/hashtag.py, agents/trend.py, agents/sound.py, context/, scrapers/own_account.py, preprocessor/scene_detect.py) may still exist; the user deletes them manually. Do NOT delete, move or edit them.
2. Environment: use the existing Anaconda environment named MAIN (do not create a new one and do not use base). Run `conda activate MAIN`, then verify `python --version` is 3.11.x and `python -c "import sys; print(sys.executable)"` shows a path containing `envs\MAIN`. In VS Code the interpreter must be MAIN (Ctrl+Shift+P -> Python: Select Interpreter), so the agent's terminal opens in it; tell the user if it does not. Then `pip install -r backend/requirements.txt`. Report any package that fails to install or any version conflict with existing packages; do not downgrade or uninstall unrelated packages without asking. Check `ffmpeg -version`; if missing, `conda install -c conda-forge ffmpeg`, and set FFMPEG_PATH/FFPROBE_PATH only if it is still not on PATH.
3. Baseline tests: run the backend and frontend test commands and the ruff command from section 4. Record the pass counts in the progress log (expected about 133 backend passed/1 skipped, 31 frontend passed). Do not fix failures yet unless they are environment issues; report them.
4. Database: apply backend/db/supabase_schema.sql ONLY. Do NOT run migration_00x..018 files (they are for the old database; leave them in place because tests read them). Before applying, edit the schema to remove the storage.buckets inserts (we use R2, not Supabase Storage). Keep everything else. Apply it with the EXISTING backend/db/init_db.py extended with an `--apply <sql file>` option (uses SUPABASE_DB_URL, runs the whole file in one transaction, rolls back and prints the exact error on failure, never prints the connection string). The Supabase MCP is not used. Later prompts reuse `--apply` for schema changes.
5. Extend the EXISTING backend/db/init_db.py (it already checks REQUIRED_TABLES and seeds competitors); do not create a new verify file. Add a `--verify` option that also prints: every table in the schema, RLS enabled per table, the vector extension, and these RPCs: record_presenter_match, cancel_analysis_job, unlink_prediction_post, plus the job-claim and deploy-gate functions defined in the schema. Exit non-zero if anything expected is missing. Running it without --verify must behave exactly as before.
6. Start the worker (`python -m worker.runner`) and the frontend (`npm ci`, `npm run dev`). The browser will ask for the temporary Basic Auth username/password from frontend/.env.local; that prompt is removed in P1.2.

DO NOT: change RLS policies, RPC bodies, or worker/job_claim.py. Do not print .env values.

TESTS / CHECKS
- `python -m db.init_db --verify` exits 0 and lists all tables/RPCs; plain `python -m db.init_db` still works.
- Worker logs a polling loop and writes a heartbeat with no errors; stop it after 30 seconds.
- Frontend: http://localhost:3000 and /settings, /competitors, /analyzer load with empty data and no console errors.
- Baseline test results pasted.

DONE WHEN: all checks pass; box P1.1 ticked; progress log updated. End with the final report format from section 4 rule 10 and do not start P1.2.
````

#### P1.2 — Object storage (Tigris) + login

Media team only. No roles: every signed-in member can use everything and sees all analyses. Settings key changes still need the existing admin key.

**User does first:**
- **Object storage (Tigris):** create a bucket with a unique lowercase name (for example `cosmetics-lk-media-videos`; no uppercase or underscores), **Standard** tier (not Archive), **Single region** (closest to Sri Lanka), Public off, snapshots off, soft delete off. Create a NEW access key limited to that bucket with the Editor role (not an admin key). Put `S3_ENDPOINT_URL=https://t3.storage.dev`, `S3_REGION=auto`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` and `S3_BUCKET` into `backend/.env` and `frontend/.env.local`. The agent sets CORS and the 14-day delete rule through the API (step 1b).
- **Login (Supabase dashboard):** Authentication → Providers → Email: enabled with password sign-in. Turn **off** "Allow new users to sign up" and "Confirm email". URL Configuration: Site URL `http://localhost:3000`. Authentication → Users → Add user: create your own account with "Auto Confirm User" ticked. To remove someone's access later, delete them in the same list.

````
Read IMPLEMENTATION_PLAN.md sections 1-4.

GOAL: (A) replace Supabase Storage with S3-compatible object storage (Tigris) for videos; (B) replace the browser Basic Auth prompt with Supabase Auth email+password login. Keep the Supabase database as is. Do Part A first and run its tests; stop and report if Part A fails.

PART A - OBJECT STORAGE
1. Backend: create backend/storage/s3.py (+ __init__.py) using boto3 and the S3_* env vars (endpoint_url=S3_ENDPOINT_URL, region_name=S3_REGION, SigV4). Functions: download_file(key, dest_path), upload_file(path, key), delete(key), exists(key), presign_get(key, expires=3600). Provider-neutral: no Tigris-specific or R2-specific code. Do not rely on the generic AWS_* env vars (other AWS credentials may exist on this machine). Add `boto3` to requirements.txt (pin the installed version) and `moto[s3]` as a test requirement.
1b. In the same module add configure_bucket() and a CLI `python -m storage.s3 --configure` that applies through the S3 API: a CORS rule (origins from S3_CORS_ORIGINS, default http://localhost:3000; methods GET, PUT, HEAD; allowed headers *; expose ETag) and a lifecycle rule expiring all objects 14 days after creation. If the key lacks permission or the service rejects it, print the exact JSON and tell the user to set it in the provider's console. Also add `--check`, which puts, heads, gets and deletes one tiny test object and prints OK or the exact error.
2. backend/worker/runner.py (the block that downloads from Supabase Storage 'videos', roughly lines 339-370): replace db.storage.from_("videos").download(...) with s3.download_file(...). Keep the guarded download directory, path confinement and cleanup. `videos.storage_path` now holds the object key.
3. Frontend: add `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`. Rewrite frontend/src/app/api/analyze/upload-url/route.js to return a presigned PUT URL (expires 15 min) for key `uploads/<videoId>/<safeName>`; keep the same JSON fields the analyzer page uses (videoId, jobId, path, filename), replacing signedUrl/token with the presigned URL. Enforce MAX_UPLOAD_MB (default 300) and a content-type allowlist (video/mp4, video/quicktime, video/webm).
4. frontend/src/app/analyzer/page.jsx: replace the Supabase signed-upload call with an XHR PUT to the presigned URL, keeping the progress bar. Update frontend/src/app/api/analyze/route.js so the stored storage_path is the object key.
5. Remove any remaining `supabase.storage` / `.storage.from_` usage. Do not touch database calls.
5b. In the existing seed step of backend/db/init_db.py, also insert the settings key `__system_deploy_paused` = {"paused": false} if missing (idempotent), so a fresh database does not pause the worker. Do not edit worker/deploy_gate.py.
Part A tests: moto round-trip (upload/download/delete/exists, presign_get has the bucket path and X-Amz-Signature); node --test for the upload-url handler (URL host comes from S3_ENDPOINT_URL; rejects 400 MB and text/plain); existing suites green. LIVE (still behind the temporary Basic Auth): run `python -m storage.s3 --configure` and `--check`; then upload a small real mp4 in the browser (this proves CORS); the object appears in the bucket; the job is queued; the worker downloads it and starts preprocessing. Paste the worker log lines.

PART B - LOGIN
6. Add `@supabase/ssr`. Extend the EXISTING frontend/src/lib/supabaseBrowser.js to use the cookie-based browser client. Keep lib/supabaseServer.js (service role, server-only data access) exactly as it is. Add only two new files: lib/supabaseAuthServer.js (cookie-based, anon key, for route handlers and server components) and lib/supabaseAuthMiddleware.js (session refresh helper for middleware). Follow the current official Supabase guide for Next.js App Router (Next 14).
7. Rewrite frontend/src/middleware.js. Public: /login, /api/health, static assets (_next/static, _next/image, favicon, logo and icon files). Everything else: call supabase.auth.getUser() (NOT getSession) so a user deleted in the dashboard is rejected immediately. No user: pages redirect to /login?next=<path> (accept only same-origin relative paths for next); /api/* returns 401 JSON {"error":"Authentication required"}. Refresh the session cookies on the response as the guide shows. Missing Supabase env vars: return 503.
8. Create the /login page (client component): email + password form, loading state, one generic error "Invalid email or password", redirect to next or "/". No sign-up, magic link, OAuth or forgot-password link (passwords are reset in the Supabase dashboard).
9. Sign out: a small block at the bottom of the sidebar (layout.jsx / components/NavLinks) showing the signed-in email and a Sign out button that goes to /login.
10. Created-by: add idempotent `ALTER TABLE analysis_jobs ADD COLUMN IF NOT EXISTS created_by UUID` and `created_by_email TEXT` to the end of backend/db/supabase_schema.sql and apply per section 4 rule 12. In the server route that creates the job, read the user from the session on the server and store both. Never accept a user id from the browser.
11. Remove Basic Auth completely: BASIC_AUTH_USERNAME/PASSWORD from code, env files and tests; remove lib/basicAuth.js if nothing else uses it. Keep ADMIN_OVERRIDE_KEY and the admin-key guard on Settings key changes and unlink-post exactly as they are.
12. If analyzer/page.jsx still uses the browser Supabase client, switch it to the new cookie-based browser client.
Part B tests: node tests for the middleware with a mocked Supabase client (signed-out page -> redirect to /login; signed-out /api/analyze -> 401 JSON; /api/health and /login public; signed-in request passes; next=https://evil.com falls back to "/"; missing env -> 503). Basic Auth tests removed or replaced. All frontend tests and `npm run build` pass; backend suite green. LIVE: visiting /analyzer signed out redirects to /login; wrong password shows the generic error; the right one opens the app; an upload creates a job with created_by_email set; Sign out works; after the user deletes a test account in the Supabase dashboard, the next request from that browser is rejected.

DO NOT: log or return the storage secret key or presigned URLs; log emails, tokens or cookies; add roles, sign-up, magic links or OAuth; put the service-role key in browser code; change RLS policies, RPCs or other DB logic.

DONE WHEN: both parts' tests and live checks pass; `grep -rn "storage.from_\|supabase.storage\|BASIC_AUTH" backend frontend/src` returns nothing. End with the final report format from section 4 rule 10 and do not start Phase 2.
````

---

### Phase 2 — AI stack

#### P2.1 — Gemini 3.1 Pro: SDK, cost guard, transcription

Gemini 3.1 Pro preview costs about $2 / $12 per million input / output tokens, roughly 20× the old Flash model. The daily budget guard below is part of this prompt for that reason.

````
Read IMPLEMENTATION_PLAN.md sections 1-4.

GOAL: (A) replace google-generativeai with the supported google-genai SDK and move to gemini-3.1-pro-preview, with a daily budget guard; (B) transcribe with Gemini and remove Groq completely. Do Part A first and run its tests; stop and report if Part A fails.

PART A - SDK, MODEL, BUDGET
FILES: backend/agents/base.py (call_gemini, call_gemini_embedding), backend/requirements.txt, backend/config/api_keys.py (keep GEMINI_POOL failover), backend/worker/cost_router.py, backend/.env.example, tests that mock genai.
SDK SHAPE (verify against the current official migration guide and Gemini 3 developer guide before coding):
  from google import genai
  from google.genai import types
  client = genai.Client(api_key=key)
  resp = client.models.generate_content(model=model_name, contents=[...],
      config=types.GenerateContentConfig(response_mime_type="application/json", ...))
  text = resp.text ; usage = resp.usage_metadata
  emb = client.models.embed_content(model="gemini-embedding-001", contents=text,
      config=types.EmbedContentConfig(output_dimensionality=768))
Video frame sampling uses types.VideoMetadata(fps=...) and stays capped at 24.
1. Rewrite the SDK calls in agents/base.py. Keep public signatures; key rotation across GEMINI_POOL; rate-limit handling; the raise-on-final-failure behavior (tests/test_call_gemini_raise.py); JSON-mode handling; 768-dim embeddings (schema column is vector(768)).
2. Model selection: GEMINI_MODEL default gemini-3.1-pro-preview. Optional per-stage overrides GEMINI_MODEL_VISION, GEMINI_MODEL_JUDGE, GEMINI_MODEL_TRANSCRIBE, GEMINI_MODEL_NARRATIVE that fall back to GEMINI_MODEL. Keep temperature/thinking at model defaults unless the Gemini 3 guide says otherwise.
3. cost_router.py: add pricing for gemini-3.1-pro-preview (input $2.00 / output $12.00 per 1M tokens for prompts up to 200K tokens; re-check the official pricing page) and gemini-embedding-001. Record real token counts from usage_metadata. DAILY_BUDGET_USD default 5; when exceeded, block new analyses with a clear message.
4. requirements.txt: remove google-generativeai, add google-genai (pin the installed version). Update .env.example.
5. Create scripts/smoke_gemini.py: one text call, one JSON-schema call, one embedding, one 5-second clip call. Print model, token counts, estimated cost. Never print the key.
Part A tests: update mocks; add tests for per-stage model fallback and budget blocking; full backend suite and ruff green; `grep -rn "google.generativeai" backend` shows no old-SDK usage; LIVE: smoke_gemini.py succeeds, then run the single-video command on a 50-second golden video (`jade_roller.mp4`; the golden files live in `..\Test\ALL VIDEOS` relative to cosmetics-video-qc, ask the user if that path is wrong) and confirm a report is produced end to end (paste the cost shown).

PART B - TRANSCRIPTION IN GEMINI, REMOVE GROQ
FILES: backend/preprocessor/transcribe.py, backend/config/api_keys.py, backend/worker/providers/base.py, backend/worker/cost_router.py, backend/worker/runner.py, backend/.env.example, backend/requirements.txt, frontend/src/app/settings/page.jsx, frontend/src/app/api/settings/route.js, frontend/src/lib/settingsKeyPolicy.js, related tests.
1. Rewrite transcribe(audio_path, language_hint=None) to call Gemini with the audio (16 kHz mono; send inline if under about 20 MB, otherwise use the Files API). Prompt: transcribe verbatim; keep Sinhala in Sinhala script and English words in English; do not translate; mark unclear parts as [inaudible]; keep brand names (use COSMETICS_PROMPT_HINT). JSON schema output: language, text, segments[{start, end, text, speaker: "S1"|"S2"|..., confidence: "low"|"medium"|"high"}], with start/end in seconds. Speaker tags are per video only.
2. Return {"text", "segments", "language", "model"}; each segment keeps start/end/text (existing consumers) plus confidence and speaker.
3. Validate timestamps: monotonic and inside the audio duration. If invalid, set the timestamps to None and add the warning "timestamps_unreliable". Never invent timestamps.
4. Remove Groq everywhere: import, GROQ_POOL, GroqExhaustedError, GROQ_* env vars, `groq` in requirements.txt, the Settings UI key slots, settingsKeyPolicy entries, cost_router/provider entries. Keep the TranscriptionProvider interface. While editing config/provider_settings.py, make the refresh path return empty settings instead of raising AttributeError when the settings table has no rows (a benign warning seen at every worker start).
5. Create scripts/golden_transcribe.py: for each *_full_audio.wav in Test/ALL VIDEOS, save the transcript next to it and print it beside the matching hand-written .txt plus WER (add `jiwer` as a dev dependency). Report only; no pass/fail threshold.
Part B tests: mocked-Gemini unit tests (valid JSON; malformed JSON raises with no fake text; invalid timestamps become None + warning; long audio uses the Files API path); full suites green; `grep -rni groq backend frontend/src` returns nothing; LIVE: golden_transcribe.py on the 3 golden audios; paste WER numbers and 2 segments per video for the user to judge.

DONE WHEN: both parts pass and the user confirms the transcripts look right. End with the final report format from section 4 rule 10 and do not start Phase 3.
````

---

### Phase 3 — Accuracy and the deterministic core

#### P3.1 — Golden-video harness, real YAMNet, real LUFS

**User does first:** copy `golden_expected.json` (given by Claude) to `eval/ground_truth/golden_expected.json` and make sure the golden videos are in `Test/ALL VIDEOS/` (`jade_roller.mp4`, `blur heavy.mp4`, `full edited.mp4`, `cosmetic lk camera movement video + edits.mp4`). Tell the agent which of the `*_music_sample.wav` / `*_full_audio.wav` files contain music; if you do not, it lists them and asks.

````
Read IMPLEMENTATION_PLAN.md sections 1-4.

GOAL: (A) one repeatable command that runs the full pipeline on the golden videos and checks results against what we know is true; (B) replace two stand-ins with the real thing: music detection (currently an energy threshold, not YAMNet) and loudness (currently RMS dBFS, not LUFS); (C) smoke-test the music providers. Run in order A, B, C.

PART A - HARNESS (measures only; do not change pipeline logic here)
1. Run `git branch -a`. If origin/pr-02/bind-keyframes exists, show the user a diff summary (eval/ scorer and keyframe-to-timestamp binding) and ask before merging anything. Do not merge without approval.
2. Create eval/run_golden.py. For each video in eval/ground_truth/golden_expected.json it calls the EXISTING single-video path of backend/worker/runner.py (`--single-video` with `--output-json`; do not copy pipeline code), saves the full report JSON to eval/out/<name>.json (gitignored) and prints a PASS/FAIL table. The JSON schema is: videos[].events[] each with `check` = detect | must_not_be_camera_motion | report_only, plus `tolerances_s`. Do not change its timings. Transcript references live in eval/transcripts/ (copy the hand-written .txt files there if they are not already). Normalise references before computing WER: strip bracketed timestamps, speaker labels and parenthetical stage notes (the `blur heavy` reference contains them and gave a misleading WER of 0.771). The harness must bypass duplicate-report reuse (use the existing explicit re-run path) and delete the videos/reports/findings/usage rows it creates unless `--keep` is passed, so repeated runs stay clean. Put schema notes as comments at the top of the script, not in a new md file.
3. Checks, each reported separately: (a) transcript WER versus the hand-written Test/ALL VIDEOS/<name>.txt (report only); (b) camera events on the camera movement video: for `detect` events the pipeline must report a camera-motion event of the matching type within tolerances_s.camera_event_match; for `must_not_be_camera_motion` events it must NOT report any camera-motion event overlapping [start_s - margin, end_s + margin]; `report_only` events are listed as found / not found and never fail. Check (b) is EXPECTED to fail in P3.1 because the pipeline still sends only keyframes to Gemini; record it and do not fix it here (P3.2 does); (c) every finding has evidence and a timestamp that maps to a real extracted frame or transcript segment, otherwise FAIL; (d) loudness present and labeled LUFS (fails until Part B, expected); (e) report status is "degraded", not silently complete, when any stage failed.
4. `python eval/run_golden.py --dry-run` validates the expected-file schema without calling Gemini.

PART B - YAMNET AND LUFS
YAMNet. FILES: backend/music/detector.py (detect_music_segments_yamnet), backend/requirements.txt, tests.
1. Port the verified code from AUDIO/AudioTest (1).ipynb (cells that load YAMNet from TF Hub, scan_audio_with_yamnet, label_bucket, merging frames into segments). Use tensorflow-cpu + tensorflow_hub; load the model once (lazy singleton); 0.48 s hop; music score minus speech score; thresholds from the notebook.
2. Keep the MusicSegment contract, rank_candidate_segments and the music orchestrator untouched. If TensorFlow or the model is unavailable, return status "detector_degraded" with a warning in the report. Never silently fall back to energy and claim music was detected.
3. Test on Test/ALL VIDEOS/*_music_sample.wav and *_full_audio.wav, asserting segment counts as the user stated. Report any TensorFlow install problem on the Anaconda main environment instead of forcing a fix.
LUFS. FILES: backend/preprocessor/audio_loudness.py and its consumers (report builder, frontend report view).
4. Add measure_loudness(video_or_wav) using ffmpeg's EBU R128 filter (`loudnorm=print_format=json` or `ebur128`): integrated LUFS, loudness range (LRA), true peak (dBTP). Keep the voice-vs-music ratio, labeled as an estimate.
5. Report fields: lufs_integrated, lra, true_peak_dbtp. The UI shows "not measured" when measurement failed; never a made-up number.
6. Test: generate a 10 s pink-noise wav at a known level with ffmpeg and assert measured LUFS within 1 LU; silence returns "not measured" with a reason.

PART C - MUSIC PROVIDERS SMOKE
7. Create scripts/smoke_music.py: run the detector, then ACRCloud, then the SongFinder fallback on one real music sample. Print the status per stage (no_music_detected / identified / unknown / provider_error). UNKNOWN is informational, never a licensing claim.

DONE WHEN: full suites and ruff green; `python eval/run_golden.py` table pasted with check (d) now passing (check (b) is expected to fail until P3.2); smoke_music output pasted. If TensorFlow will not install in MAIN, stop after Part A and report the exact error. End with the final report format from section 4 rule 10 and do not start P3.2.
````

#### P3.2 — Whole-video Gemini analysis (replaces snapshots)

Decision: Gemini must see the whole video, not 5–10 snapshots. Verified in the code: `extract_keyframes` gives one still every 3–5 s to classification, visual review, brand review and narrative features; OpenCV camera intervals are stored but never become report events; `EventExtractor`, `ConsensusJudge` and `extract_camera_chunked_frames` exist but nothing calls them. A whole-video Gemini 3.1 Pro prompt found every camera move and transition within about 0.3 s. Expect a few cents per Gemini call for a 1-minute video; the live check prints real per-stage costs.

````
Read IMPLEMENTATION_PLAN.md sections 1-4. P3.1 must be done.

GOAL: Gemini sees the WHOLE VIDEO (not snapshots) for all visual understanding, and camera movements / transitions / effects become real, timestamped report events. Do Part A first and run its tests; stop and report if Part A fails.

CURRENT STATE (verified): worker/orchestrator.py calls preprocessor.extract_frames.extract_keyframes (5-10 stills, one every 3-5 s) and passes them to agents.classifier.classify, agents.visual.review_visual, agents.brand.review_brand, agents.narrative_features and the presenter code. analyze_camera_and_focus_opencv returns camera_intervals that are only stored in artifacts. agents/event_extractor.py (EventExtractor, VisualEvent), preprocessor/consensus_judge.py (ConsensusJudge) and extract_camera_chunked_frames are not called anywhere. Reuse VisualEvent; do not add a second event type.

PART A - VIDEO INPUT LAYER (agents/base.py, worker/orchestrator.py)
1. Add upload_video(path) -> ref (Files API; wait until the file is ACTIVE with a 120 s timeout; fail closed on FAILED or timeout), delete_video(ref) and video_part(ref) (a types.Part for the uploaded file). Optional env GEMINI_VIDEO_FPS: unset = Google's default sampling (use this first); if set it must be <= 24 (hard cap).
2. Extend call_gemini(prompt, images=None, video=None, model_name=None, stage=None): when video is given, contents=[video_part, prompt, *images]. Keep the existing signature and behaviour for callers that pass images only.
3. orchestrator: upload ONCE per job before the first vision stage, keep the ref in the job context, and delete it in a `finally` at the end of the job (success, failure and cancel). If the upload fails, continue with the existing keyframe path and add the warning "degraded_snapshots_only" to the report (never silently).
4. Usage/cost: the existing usage ledger must record video tokens from usage_metadata.
Part A tests (mocked): upload waits for ACTIVE; FAILED raises; delete is called on success, on failure and on cancel; call_gemini builds contents with the video first; GEMINI_VIDEO_FPS above 24 is rejected; an upload failure produces the degraded warning and the old path still runs.

PART B - EVENTS PASS AND STAGE SWITCH
5. New agents/video_events.py + prompts/video_events_prompt.txt: a DEDICATED camera/transition pass over the whole video (do not merge it into the multi-category visual prompt; a forced taxonomy made models miss zooms). Prompt requirements: watch the whole video; list EVERY camera movement (zoom_in, zoom_out, pan, tilt, handheld_shake, dolly) and EVERY editorial transition or effect (hard_cut, jump_cut, flash, glitch, fade, whip, speed_ramp, overlay); a zoom or pan done by scaling/cropping in the edit counts as camera motion (digital zoom); editorial transitions are NOT camera motion; for each give start_s and end_s in seconds from the start (one decimal), type, category (camera_motion | editorial_transition | effect), confidence 0-1 and a one-line description. JSON-schema output. Validate 0 <= start <= end <= video duration (from ffprobe); drop invalid events and add a warning; never invent timestamps. Convert to the existing VisualEvent dataclass (add a category value only if needed).
6. Wire it into the existing vision_events stage in worker/orchestrator.py: save the events in the report as `video_events`; where they overlap, attach the OpenCV camera_intervals motion score as evidence; show them in the Analyzer report as a simple timeline list (frontend/src/lib/reportMapping.js and the existing report component; no new page). Pass the events to the visual review prompt as known events so editorial transitions are not reported as camera problems.
7. Switch classify, review_visual, review_brand and extract_narrative_features to take the whole video (video=) instead of the keyframe images; update their prompts to ask for timestamps in seconds from the start of the video. Keep their output shapes unchanged so the judge and the report need no changes. Fall back to keyframes only when the upload failed (with the warning from step 3).
8. Keep keyframes for UI thumbnails and as evidence frames. When Gemini gives a finding timestamp, extract the frame at that timestamp with the existing ffmpeg helper and attach it as evidence, so evidence is a real frame (supports checks A1-A2 in P3.3).
9. Do NOT wire ConsensusJudge or change blur/focus logic in this prompt (P3.3).
Part B tests: video_events parsing and validation (valid events; end before start dropped; beyond duration dropped; bare list vs wrapper; malformed JSON raises with no fake events); an orchestrator test that all four agents receive video= when the upload succeeded and images when it failed; existing suites green.

LIVE (real Gemini; report cost per stage):
- `python eval/run_golden.py` on the camera movement video: check (b) must pass (all 3 `detect` events found within the tolerance; none of the 7 `must_not_be_camera_motion` events reported as camera motion; report_only events listed). If it does not pass, iterate on the prompt only (max 3 tries), then report.
- Run jade_roller.mp4 end to end: the report still completes; compare the total cost with the previous $0.18 and paste the per-stage costs.
- Confirm the uploaded file is deleted after the job (list files through the Files API).

DONE WHEN: check (b) passes, a full report completes, costs are pasted. End with the final report format from section 4 rule 10 and do not start P3.3.
````

#### P3.3 — Evidence-backed findings pass

````
Read IMPLEMENTATION_PLAN.md sections 1-4.

GOAL: use the golden harness to find and fix the smallest causes of wrong or invented output. Work as a loop: run `python eval/run_golden.py` -> pick ONE failing check -> find the root cause -> smallest fix -> re-run. Max 3 iterations per problem, then report.

CHECKLIST (each must be visible as pass/fail in the report):
A1 No fabricated data: every finding carries evidence (frame ids or transcript segment ids); its timestamp comes from those. If unknown, the field is null and the UI says "unknown".
A2 Evidence frame: each finding's timestamp is verified by extracting the frame at that time (P3.2 step 8) and the frame is attached; a finding whose timestamp is outside the video, or whose frame cannot be produced, is rejected or marked unknown.
A3 Transcript uncertainty: low-confidence or [inaudible] segments are not used as proof of a Must-Fix finding.
A4 CTA: one reconciled CTA verdict from transcript + on-screen text + vision; conflicting sources lower the confidence and say so.
A5 Fail closed: invalid or partial Gemini JSON produces a warning and a "degraded" report, never default or invented values (judge confidence stays null, not 0.5). Known case: agents/visual.py returns empty findings silently when the response is neither a list nor a dict; make it raise or add a warning.
A6 Brand/catalog: brand and product names normalize against backend/rules.json (spelling variants); no false "wrong product" findings from spelling alone.
A7 API/UI: the report API and Analyzer page show unknown / not measured / degraded states honestly.
A8 Persistence: the audit trail (model, prompt version, warnings, stage timings) is saved with the report.
A9 Blur/focus consensus: `ConsensusJudge` exists but nothing calls it. Using the `blur heavy` golden video, wire it for blur/focus findings (OpenCV measurement vs the Gemini label from the whole-video review; the judge fires only on disagreement). If the harness shows blur is already reported correctly, report that no wiring is needed. P3.3 Part C3: still not wired. The C2/C3 probes show Gemini can be made to report the sustained foreground blur on `blur heavy` (3/3 with variant C and 3/3 with variant D on gemini-4-argon), but the same instruction also raises Must-Fix foreground blur on `jade_roller` (3/3) and `camera movement` (2/3), so the Gemini label cannot be trusted per clip; and whole-frame sharpness cannot see foreground blur anyway, because the OpenCV focus intervals run on a 640-px resize (a blur heavy frame measures 42 at full resolution and 106 after it, threshold 50). Wiring deferred until at least 3 more golden clips exist; A9 reports KNOWN LIMIT for blur heavy in the meantime.

Also: GEMINI_MODEL_JUDGE is wired in agents/base.py but has no call site. If the judge/consensus path calls Gemini, pass stage="judge"; otherwise leave it.

RULES: change prompts or code only where a failing check points. Do not add features. Keep existing tests green and add one regression test per fix.

DONE WHEN: the harness has no FAIL for A1-A9 on the 3 golden videos, check (b) on the camera movement video still passes, and the user has reviewed one full report and agrees. End with the final report format from section 4 rule 10 and do not start Phase 4.
````

---

### Phase 4 — Feature completion

#### P4.1 — Apify and ads smoke test, seed scrape

**User does first:** in Settings (now behind login), add the competitor handles. Own accounts (the brand's own channels) are **NOT** scraped — by user decision (P4.4): `ingest --all`, `scrapers/scheduler` and `competitors/scheduler` skip them, no scraper is called for them, and the own-account UI is not shown. The `own_accounts` / `own_account_config` / `own_account_snapshots` tables and columns stay in the database untouched.

````
Read IMPLEMENTATION_PLAN.md sections 1-4.

GOAL: prove scraping, ads and YouTube work with real keys, and seed 10-20 recent posts per platform.

STEPS
1. Use the EXISTING CLIs; do not write new scraper code. `python -m competitors.ingest_competitor --platform <p> --account <handle> --n <N> [--ads] [--force]` and `--all`, `python -m scrapers.run_scraper ...`, `python -m db.manage_competitors --list/--save`. If a safe dry-run option is missing in ingest_competitor.py, add a `--dry-run` flag to that file (prints what would be scraped, calls nothing).
2. Run dry-run, then live with `--n 3` for ONE competitor per platform. Verify rows in competitor_posts, competitor_ads, scraper_runs (status success/partial/error with message).
3. Ads dedup check: run the ads scrape (`--ads`) twice for the same competitor; assert no duplicate (platform, ad_archive_id) rows and that last_seen_at changes while id and captured_at do not.
4. Seed: scrape 10-20 recent posts per platform (`--n 15`) for each competitor through the normal ingest path (`--all`). Do not write a separate backfill system. Own accounts are NOT scraped (user decision, P4.4).
5. Stay within Apify credits: ask the user before any run expected to exceed 100 items per platform.

TESTS: existing scraper/ad tests green; paste the CLI outputs and the row counts.
DONE WHEN: Competitor Intelligence page shows real posts and ads; the Dashboard shows no own-account section at all (own accounts are not scraped — by user decision — so nothing is shown for them, with no empty-state error). End with the final report format from section 4 rule 10 and do not start P4.2.

````

#### P4.2 — People / speakers via Gemini (replaces Face++)

The idea: Gemini finds every distinct person on screen in each video, and a persistent roster remembers them, so the same person is recognised in later videos. Gemini compares crops you send it; it has no memory between calls, so the roster of reference crops lives in our database and object storage. This is less reliable than a dedicated face-embedding model, so the prompt has an accuracy gate you must approve before the UI is built.

**User does first:** pick 6–10 short clips or frames that include at least two different people, with the same person in at least two clips. Write who is who in `eval/ground_truth/people_expected.json` (the agent creates the empty template; you fill it).

````
Read IMPLEMENTATION_PLAN.md sections 1-4. P1.2 (object storage) must be done.

GOAL: replace Face++ with Gemini-based person detection and a persistent "Speakers" roster. For each video, find every distinct on-screen person, match each against the roster, or create a new one. Matching must be idempotent per analysis.

DESIGN (follow it)
- Detect (whole video): one Gemini call over the already-uploaded whole video (P3.2) returns JSON listing the distinct people: person_ref (P1, P2, ...), role (presenter | guest | hands_only | other), estimated screen-time share (0-1), a short appearance note, and 1-3 timestamps (seconds) where the face is clearly visible. hands_only people are stored but never matched.
- Locate: for each timestamp, extract that frame with the existing ffmpeg helper and send the single image to Gemini for face_visible (bool) and box_2d [ymin, xmin, ymax, xmax] on a 0-1000 scale (verify against the current Gemini docs). Keep the sharpest frame per person.
- Crop: crop each person's best frame with OpenCV/Pillow using the box (about 15% padding), save as JPEG, upload to object storage as presenters/<cluster_id>/ref_<n>.jpg (private).
- Match: the roster is presenter_clusters that have reference images (cap 20 clusters, 2 references each, newest first). One Gemini call per detected person: send the new crop, then the labeled reference crops (put the cluster id in text before each image). Output JSON: {match_cluster_id or null, confidence 0-1, reasoning using visible features only}.
- Decision: match only if confidence >= PERSON_MATCH_MIN (default 0.85); otherwise register a NEW cluster. Never auto-merge on lower confidence.
- Reference growth: on a confident match (>= 0.92) add the new crop as another reference, max 4 per cluster.
- Register/increment: extend the EXISTING PresenterRegistry in backend/intelligence/presenter.py (do not create a second registry) and keep its idempotent flow (presenter_operations table, RPCs record_presenter_match and complete_presenter_registration). Keep PresenterSignature and the spread multipliers (0.80 known, 1.45 new, 1.0 none) so prediction code does not change. The PRIMARY person (role presenter with the largest screen share) drives the prediction; all others are stored. Also fix the `maybe_single()` returning None -> AttributeError that the worker logs as "Presenter idempotency store unavailable".
- Transcript speakers: P2.1 already tags transcript segments S1/S2 per video. Do not link tags to roster people yet.

SCHEMA (edit backend/db/supabase_schema.sql, apply the same way as in P1.1)
- presenter_clusters: add ref_image_keys TEXT[] DEFAULT '{}' and appearance_notes TEXT.
- New table video_people(video_id UUID, cluster_id UUID, role TEXT, screen_share NUMERIC, match_confidence NUMERIC, is_primary BOOLEAN, created_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (video_id, cluster_id)) with RLS enabled and service-role-only access like the other tables.

REMOVE Face++: delete backend/intelligence/facepp_client.py; remove FACEPP_* from env files, the Settings UI (frontend/src/app/settings/page.jsx), the settings API route, settingsKeyPolicy, config/provider_settings and the tests that reference it (tests/test_provider_settings.py and presenter tests). `grep -rni "facepp\|face++" backend frontend/src` must return nothing.

STEP ORDER
1. Schema + backend detect/crop/match + Face++ removal.
2. ACCURACY GATE: create scripts/people_eval.py. It reads eval/ground_truth/people_expected.json, runs detect + match on those clips, and prints: correct matches, WRONG MERGES (different people matched together), MISSED MATCHES (same person split into two clusters). Wrong merges are worse than splits. Print the numbers and STOP for user review. Do not start the UI until the user approves. If Gemini refuses or is unreliable, propose the fallback (a local face-embedding model) and ask the user first.
3. After approval: small UI. Settings -> "People" tab listing clusters with reference thumbnails (presigned GET URLs), editable label, sample count, average views; actions: rename, merge into another cluster (moves video_people rows, references and counts, with a confirm dialog), delete. Report page: primary presenter label, "known" or "new" badge, match confidence, and other detected people.

DO NOT: send any image of a person anywhere except to Gemini and the private storage bucket; log image bytes or presigned URLs.

TESTS: mocked-Gemini unit tests for: new person; confident match; low-confidence match becomes new; hands_only ignored; two people in one video; idempotent re-run (counter not double-incremented, no duplicate cluster or video_people row); merge action. Existing suites green.
LIVE: run 3 videos, show the roster before and after, re-run one job to prove idempotency.
DONE WHEN: gate numbers approved by the user, UI works, Face++ is gone. End with the final report format from section 4 rule 10 and do not start P4.3.
````

#### P4.3 — History, PDF export, cost view

````
Read IMPLEMENTATION_PLAN.md sections 1-4.

GOAL: three small features: analysis history, PDF export, and a cost view.

0. First check the Dashboard, Analyzer and Settings pages and the existing API routes for any history or cost UI; extend what exists.
1. History (frontend): a History list in the Analyzer page (or /analyzer/history) showing past jobs: date, filename, who created it (created_by_email), status, Must-Fix count, platforms. Clicking opens the saved report. Use the existing analyses/reports API routes; add one list route if missing.
2. PDF export: PDF generation stays in Python (backend/export/export_pdf.py, fpdf2). When a report completes, the worker generates the PDF, uploads it to object storage at reports/<video_id>.pdf, and stores the key in reports.pdf_key (add the column to supabase_schema.sql and apply it). A frontend route returns a presigned GET URL; the report page shows an "Export PDF" button. Sinhala/non-Latin text must render (embed a Unicode font; check with a golden report that has Sinhala text).
3. Cost view: in Settings (Costs tab) show per-video cost, today's total, this month's total, and the daily budget from DAILY_BUDGET_USD, read from the existing usage_events data. Show a "budget reached" state when new analyses are blocked (from P2.1). No new charts library.

TESTS: backend test that a completed job produces a PDF key; frontend tests for list formatting and the export route; manual: open an old report from History, export its PDF and open it; the Costs tab matches the cost printed by the single-video run.
DONE WHEN: all three work on a real report. End with the final report format from section 4 rule 10 and do not start Phase 5.
````

---

### Phase 5 — Hardening

#### P5.1 — Sentry, CI, secret hygiene, key rotation

**User does first:** create two Sentry projects (Python, Next.js) and add `SENTRY_DSN_BACKEND` and `NEXT_PUBLIC_SENTRY_DSN` to the `.env` files. Optionally add `SENTRY_AUTH_TOKEN` for source maps.

````
Read IMPLEMENTATION_PLAN.md sections 1-4.

GOAL: errors and slow stages from the worker and the frontend show up in Sentry with useful tags and no secrets; CI runs on every push. Do Part A, then Part B.

PART A - SENTRY
Backend:
1. Add sentry-sdk. Create backend/observability.py: init only if SENTRY_DSN_BACKEND is set (otherwise a clean no-op); environment from APP_ENV (default "local"); release from the git SHA when available; send_default_pii=False; before_send scrubs anything that looks like an API key, JWT, presigned URL, Authorization header, or absolute local file path (reuse the path-stripping helper if present).
2. Call init at worker startup. Capture exceptions in StageRunner failures and in the runner's claimed-job except block. Tags: job_id, video_id, stage, provider, model. Do not send expected rate-limit retries as errors; send them as breadcrumbs.
3. Add `python -m scripts.sentry_test` that sends one test event.
Frontend:
4. Add @sentry/nextjs following the current docs for Next.js 14.2 (client, server and instrumentation setup; check whether next.config.cjs needs the instrumentation hook flag for 14.x). Scrub request bodies and headers. Attach only the Supabase user id (never the email) to events. Add a /api/sentry-test route that requires a signed-in user AND the admin override header (use the existing shared admin auth helper).
Part A tests: backend unit tests (no-op without DSN; scrubber removes a fake key, a presigned URL and a Windows path); frontend test that the test route returns 401 signed-out and 403 without the admin header. LIVE: run sentry_test and the frontend test route; confirm both events appear in Sentry with tags and without secrets; force a failure in one pipeline stage and confirm it appears with job_id and stage.

PART B - CI, SECRETS, ROTATION
5. CI: if .github/workflows/ci.yml is missing, create it; if it exists, add only the missing jobs. Jobs: backend (Python 3.11, pinned ruff 0.16.8, pytest with the supabase integration test excluded), frontend (Node 22, npm ci, npm test, npm run build), secret scan (gitleaks). No production secrets in CI. Add .github/dependabot.yml (pip in /backend, npm in /frontend, weekly). Optional, only if the user agrees: one Playwright test that opens /login and checks the form renders.
6. Secret hygiene: confirm `git ls-files | findstr /i "\.env"` shows only .env.example files; confirm .gitignore covers .env, .env.*, data/, backend/data/ (downloads, frames, exports: the current patterns are anchored to the repo root and miss it), Test/, eval/out/. `.github/workflows/` is empty in the current repo. Run scripts/build_support_archive.py and confirm the archive has no .env, caches, videos or frames.
7. Key rotation checklist (names only, no values) written to the progress log as the user completes each: Gemini, Apify (all tokens), ACRCloud, RapidAPI/SongFinder, Supabase (new project, done), object storage key (new), Sentry DSNs. Old keys from the shared zip must be revoked at each provider.
8. Record the dependency audit result (`npm audit --omit=dev`, `pip-audit`) in the progress log. Also verify the gemini-3.1-pro-preview and gemini-embedding-001 prices on the official pricing page and correct backend/worker/cost_router.py (the embedding rate of $0.15 per 1M input tokens is unverified). Do not upgrade Next.js yet (P6.1).

DONE WHEN: Sentry live checks pass; CI passes on a branch push; the rotation checklist is ticked by the user. End with the final report format from section 4 rule 10 and do not start Phase 6.
````

---

### Phase 6 — Hosting (do later)

Decision notes (checked Nov 2026):
- **Worker host:** Fly.io has no real free tier (trial is only about 2 machine-hours or 7 days; a card is generally required). Your stack notes put a 256 MB machine at about $2.19/month, but our worker needs 1–2 GB of RAM, so expect more. Cloudflare Workers/Pages cannot run this Python worker; Cloudflare Containers can but need the paid Workers plan. Any Docker-capable host works; choose when you reach this phase.
- **Frontend:** keep on Vercel. Vercel's free Hobby plan is personal/non-commercial only, so a Cosmetics.lk tool needs Pro ($20/month) or a move to Cloudflare (OpenNext adapter, extra work).
- **Supabase free plan:** projects pause after a week of inactivity and there are no backups. A running worker keeps the database active; for the real team tool consider Pro ($25/month) or scheduled `pg_dump` backups.
- **Optional:** a Better Stack free heartbeat monitor on the worker, alerting if it stops.

#### P6.1 — Containerize, deploy, acceptance

````
Read IMPLEMENTATION_PLAN.md sections 1-4. Do Part A, report the measurements, and wait for the user to choose the host before Part B.

PART A - CONTAINER AND SIZING
1. Create backend/Dockerfile (python:3.11-slim, ffmpeg, libsndfile, tensorflow-cpu as in requirements, non-root user) and docker-compose.yml for local parity (worker only; env from .env).
2. Run eval/run_golden.py inside the container and compare with the local run; differences must be explained.
3. Measure peak memory and time on the longest golden video and on one 4-minute reel; record in the progress log so the host size can be chosen. Optional informational run: one 20-minute video.
4. Upgrade Next.js to the current patched major (check the advisory list first), run frontend tests and build, fix breakage.

PART B - DEPLOY (after the user picks the host)
5. Deploy the worker container to the chosen host with secrets from its secret store; restart-on-failure policy; one worker. Remove or adapt EC2-specific files (deploy.sh, backend/worker/cosmetics-analyzer-worker.service, Healthchecks env names).
6. Deploy the frontend to Vercel. Set ADMIN_OVERRIDE_KEY, Supabase, S3_* storage and Sentry variables for Production and Preview. Add the production domain to S3_CORS_ORIGINS and run `python -m storage.s3 --configure`; add it to Supabase Auth's Site URL and redirect URLs.
7. Acceptance (record pass/fail): signed-out visitors are redirected to /login and a deleted user is rejected; /api/health is public and minimal; upload -> report on a 50-second video; a 4-minute reel completes; Stop button cancels a job; an error shows up in Sentry; PDF export works; storage lifecycle rule is active; worker survives a restart and picks up a queued job.
8. Write a 15-line deploy/rollback runbook at the end of this file (section 9).

DONE WHEN: container passes the golden run; host chosen and sized from the measurements; all acceptance items pass.
````

---

## 7. Deferred (do not build now)

Prediction v2 ML layer (after several hundred labeled post actuals), native YouTube/Instagram/TikTok owner APIs, roles and audit log, in-video product recognition, TwelveLabs, music recommendations (needs a licensed catalog), MarketMirror price monitoring, scaling beyond one worker.

---

## 8. Product rules (reference for agents)

**Pipeline:** upload (object storage) → job (`analysis_jobs`, stages) → preprocessing (FFmpeg metadata/frames/scene candidates; OpenCV blur, optical-flow motion) → speech (Gemini transcript) + music (YAMNet → ACRCloud → SongFinder → UNKNOWN) → classification → vision (Gemini sees the whole uploaded video: a dedicated camera/transition events pass plus classification, visual, brand and narrative reviews; keyframes only for thumbnails and evidence) → QC judge → intelligence (novelty, people) → prediction (only if no Must-Fix) → report.

**Findings:** fields `id, title, severity, timestamp_start, timestamp_end, description, evidence, sources, confidence, rule_id, recommendation`. Severity: **Must-Fix** (wrong price, prohibited claim, severe audio problem, critical safe-zone violation, unreadable critical text, wrong product), **Recommended** (weak hook, pacing, CTA placement, music over speech, clutter), **Strategic** (angle, competitor gap, trend, format). Only Must-Fix blocks prediction.

**Judge:** OpenCV measures, Gemini interprets, Judge fires only on disagreement (never a third vote). This is model-consensus calibration, not benchmarked accuracy.

**Music states:** `no_music_detected / identified / unknown / provider_error`. No music = zero provider calls. Provider error never becomes `unknown`. Unknown is informational, never a licensing conclusion.

**Prediction v1:** retrieve similar own and competitor posts → weighted distribution → adjust (novelty, presenter, timing) → p25/p50/p75 + confidence. Gemini explains the numbers; it never invents them. A new presenter widens the range and says so. What-If: change presenter/hook/time/format and show alternative ranges (estimates, not guarantees). Feedback: collect actuals at 1h/6h/24h/72h/7d, track forecast error.

**Platform rules:** per-platform max duration, safe zones, hook window, CTA required, logo required, CTA severity are enforced at runtime from Settings.

**Duplicates:** SHA-256 exact, dHash near-duplicate; offer report reuse with an explicit re-run; analysis version stored per report.

**Competitor ads:** Meta and TikTok ad libraries via Apify, spend/reach nullable when undisclosed; dedup on `(platform, ad_archive_id)`; synthetic ids include the competitor name; `last_seen_at` updates, `id` and `captured_at` do not.

**Security:** service-role key and all provider keys server-side only; every page and API route except `/login` and `/api/health` requires a signed-in Supabase user (checked with `getUser()`); admin override via one header-only constant-time helper for Settings key changes; public `/api/health` returns a minimal status contract; no secrets in logs or archives; people reference images stay in a private storage bucket.

**Key tables:** `videos, analysis_jobs, analysis_stages, classifications, findings, reports, evidence, platform_rules, brand_rules, settings, own_accounts, competitors, own_posts, competitor_posts, competitor_ads, content_embeddings, presenter_clusters, presenter_operations, video_people, prediction_*, scraper_runs, usage_events`.

---

## 9. Deploy / rollback runbook

(Written in P6.1.)

---

## 10. Files to delete once this plan is accepted

Delete: `NOW/` (5 files), `Test/evidence/phase0_cleanup.md`, `cosmetics-video-qc/spec.md`, `cosmetics-video-qc/README.md`, `cosmetics-video-qc/DEPLOYMENT.md`, `cosmetics-video-qc/backend/reference/README.md`, `AUDIO/gap_closure_questionnaire_v6_final.md`, `AUDIO/For Now Issues.md`, `AUDIO/song_side_implementation_spec (1).md`.

Keep (not plans): `AUDIO/AudioTest (1).ipynb` until P3.1 ports YAMNet; `Data/*.md` (analytics exports); `Test/ALL VIDEOS/` (golden transcripts and audio).
