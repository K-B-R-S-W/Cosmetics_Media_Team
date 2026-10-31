# Master Spec Gap Audit — Code-Verified

> **Audit date:** 2026-09-17 (Updated post Phase 13 Implementation & Full Test Verification)
> **Method:** Every claim below was verified by reading actual source files, executing backend `pytest` (60/60 passed), and validating Next.js production build (`npm run build` compiled 8/8 routes cleanly).
> **Spec:** [cosmetics-video-analyzer_master-spec_v1 (2).md](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-analyzer_master-spec_v1%20%282%29.md)

---

## Summary

| Status | Count | Phases |
| :--- | :---: | :--- |
| ✅ Complete | 14 | Phases 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13 |
| ⬜ Candidate / Next | 0 | None (All V1 Phases Implemented) |
| ⬜ Deferred Post-V1 | 1 | Phase 14 (Prediction v2 ML Layer) |
| **Total phases in spec** | **15** | Phases 0–14 |

---

## Phase-by-Phase Detail

---

### ✅ Phase 0 — Repository Reset & Baseline Audit (§5)

**Status: COMPLETE**

| Spec requirement | Status | Evidence |
| :--- | :--- | :--- |
| Freeze baseline tag | ✅ Done | `git tag -l` → `v0-baseline` |
| Remove `ingestion/` dead code | ✅ Done | `ingestion/` directory completely removed from repository |
| Remove Kaggle/Qwen setup | ✅ Done | No ngrok/Qwen references in live code |
| Archive diagnostic probes | ✅ Done | [reference/](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/reference) with README |
| Delete stale root `.env` | ✅ Done | Root `.env` no longer exists |
| Ignore database and environment files | ✅ Done | `*.db`, `.env`, `.env.local` strictly covered by `.gitignore` |

---

### ✅ Phase 1 — Cloud Foundation / Supabase (§6)

**Status: COMPLETE**

| Spec requirement | Status | Evidence |
| :--- | :--- | :--- |
| Central Supabase database client | ✅ Done | [client.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/db/client.py) provides `get_db()` singleton connection manager |
| Complete schema & table migration | ✅ Done | [supabase_schema.sql](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/db/supabase_schema.sql) + [migration_001](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/db/migration_001_missing_tables.sql) |
| Backend SQLite elimination | ✅ Done | All 18 backend modules migrated to `get_db()`; zero `import sqlite3` in production |
| Server-side frontend client | ✅ Done | [supabaseServer.js](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/lib/supabaseServer.js) utilizes `SUPABASE_SERVICE_ROLE_KEY` |
| Client-side frontend client | ✅ Done | [supabase.js](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/lib/supabase.js) utilizes `NEXT_PUBLIC_*` credentials |
| Storage buckets setup | ✅ Done | Video & frame buckets configured in schema |
| Integration tests | ✅ Done | [test_supabase_integration.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/tests/test_supabase_integration.py) passing |

---

### ✅ Phase 2 — Worker & Orchestration (§7)

**Status: COMPLETE**

| Spec requirement | Status | Evidence |
| :--- | :--- | :--- |
| `runner.py` daemon mode | ✅ Done | [runner.py:210-264](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/worker/runner.py#L210-L264) actively polls and processes `analysis_jobs` |
| `job_claim.py` atomic concurrency | ✅ Done | [job_claim.py:81-124](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/worker/job_claim.py#L81-L124) claims jobs using `.eq("status", "queued")` |
| Stage & progress reporting | ✅ Done | Live stage strings and progress % written to Supabase during pipeline execution |
| Result persistence | ✅ Done | Reports and findings written to `reports` and `findings` tables in Supabase |
| Non-blocking API routes | ✅ Done | [api/analyze/route.js](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/api/analyze/route.js) creates job and returns in <200ms |
| Status & Report endpoints | ✅ Done | [api/analyze/[jobId]/status](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/api/analyze/%5BjobId%5D/status/route.js) and [api/analyze/[jobId]/report](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/api/analyze/%5BjobId%5D/report/route.js) operational |
| Polling UI & refresh survival | ✅ Done | [analyzer/page.jsx](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/analyzer/page.jsx) polls every 2s and persists active jobs in `localStorage` |
| Auxiliary routes migrated | ✅ Done | `dashboard`, `competitors`, `settings/competitors` all talk directly to Supabase |

---

### ✅ Phase 3 — Video Preprocessing Core (§8)

**Status: COMPLETE**

| Spec requirement | File | Verified? |
| :--- | :--- | :---: |
| FFmpeg frame extraction + scene-change | [extract_frames.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/preprocessor/extract_frames.py) | ✅ |
| OpenCV camera motion (zoom-in/out/pan/tilt/shake) | [opencv_motion.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/preprocessor/opencv_motion.py) | ✅ |
| Blur/sharpness scoring | [opencv_motion.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/preprocessor/opencv_motion.py) | ✅ |
| 3-layer consensus adjudication (OpenCV → Gemini → Judge) | [consensus_judge.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/preprocessor/consensus_judge.py) | ✅ |
| Scene detection | [scene_detect.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/preprocessor/scene_detect.py) | ✅ |

---

### ✅ Phase 4 — Speech & Music Pipeline (§9)

**Status: COMPLETE**

| Spec requirement | File | Verified? |
| :--- | :--- | :---: |
| Groq / Faster-Whisper transcription | [transcribe.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/preprocessor/transcribe.py) | ✅ |
| Audio loudness (LUFS / EBU R128) | [audio_loudness.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/preprocessor/audio_loudness.py) | ✅ |
| YAMNet music segment detection | [detector.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/music/detector.py) | ✅ |
| ACRCloud fingerprint provider | [acrcloud.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/music/providers/acrcloud.py) | ✅ |
| SongFinder fallback provider | [songfinder.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/music/providers/songfinder.py) | ✅ |
| Music orchestration (cheapest-first-then-fallback) | [music/orchestrator.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/music/orchestrator.py) | ✅ |

---

### ✅ Phase 5 — Multimodal Understanding / Gemini (§10)

**Status: COMPLETE**

| Spec requirement | File | Verified? |
| :--- | :--- | :---: |
| Gemini 3.7 Flash adapter | [base.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/agents/base.py) | ✅ |
| Multi-key rotation (GEMINI_API_KEY_1–5) | [base.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/agents/base.py) | ✅ |
| Content classification | [classifier.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/agents/classifier.py) | ✅ |
| Visual review (finding extraction) | [visual.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/agents/visual.py) | ✅ |
| Event/effects extraction from Gemini responses | [event_extractor.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/agents/event_extractor.py) | ✅ |

---

### ✅ Phase 6 — Evidence Fusion & QC Judge (§11)

**Status: COMPLETE**

| Spec requirement | File | Verified? |
| :--- | :--- | :---: |
| Evidence fusion across visual/audio/brand/content | [judge.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/agents/judge.py) | ✅ |
| Verdict assignment (READY / NEEDS FIXES / STRATEGIC REVIEW) | [judge.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/agents/judge.py) | ✅ |
| Prediction hard gate (blocks prediction when Must-Fix > 0) | [orchestrator.py:118-142](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/worker/orchestrator.py#L118-L142) | ✅ |
| Audio QC review | [audio.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/agents/audio.py) | ✅ |
| Brand compliance review | [brand.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/agents/brand.py) | ✅ |
| Platform rules engine | [platform_rules.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/agents/platform_rules.py) | ✅ |

---

### ✅ Phase 7 — Content Similarity & Novelty Engine (§12)

**Status: COMPLETE**

| Spec requirement | Status | Evidence |
| :--- | :--- | :--- |
| SHA-256 duplicate detection | ✅ Done | [similarity.py:50-70](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/intelligence/similarity.py#L50-L70) queries `content_features.content_sha256` |
| dHash perceptual fingerprint | ✅ Done | [similarity.py:40-53](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/intelligence/similarity.py#L40-L53) difference hash for visual frames |
| 8-feature family extraction | ✅ Done | `classifier.py` extracts product & format; `narrative_features.py` extracts hook & CTA; `opencv_motion.py` extracts visual style |
| Semantic vector embedding | ✅ Done | [base.py:94-160](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/agents/base.py#L94-L160) `call_gemini_embedding()` generates 768-dim vectors via `gemini-embedding-001` |
| `content_embeddings` table | ✅ Done | [migration_002](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/db/migration_002_intelligence_and_embeddings.sql) `pgvector` table |
| Orchestrator DB persistence | ✅ Done | [orchestrator.py:320-410](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/worker/orchestrator.py#L320-L410) persists `content_features` & `content_embeddings` |

---

### ✅ Phase 8 — Presenter / Talent Signature (§13)

**Status: COMPLETE**

| Spec requirement | Status | Evidence |
| :--- | :--- | :--- |
| Face/person detection | ✅ Done | [facepp_client.py:40-75](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/intelligence/facepp_client.py#L40-L75) sequential keyframe face detection |
| 1:N FaceSet search & clustering | ✅ Done | [facepp_client.py:77-120](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/intelligence/facepp_client.py#L77-L120) with dynamic 1e-4 FAR threshold |
| Historical stats propagation | ✅ Done | [presenter.py:80-110](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/intelligence/presenter.py#L80-L110) copies `sample_size`, `avg_views`, `median_views`, `avg_engagement` |
| Safe register-first ordering | ✅ Done | [presenter.py:112-135](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/intelligence/presenter.py#L112-L135) Face++ register called before `presenter_clusters` insert |
| Missing-row guard & UUID null-mapping | ✅ Done | [presenter.py:87-95](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/intelligence/presenter.py#L87-L95) and [orchestrator.py:380-390](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/worker/orchestrator.py#L380-L390) map non-UUIDs to SQL `NULL` |
| In-memory FaceSet token caching | ✅ Done | [facepp_client.py:150-195](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/intelligence/facepp_client.py#L150-L195) caches in `_CACHED_FACESET_TOKEN` |

---

### ✅ Phase 9 — Competitor Intelligence (§14)

**Status: COMPLETE**

| Spec requirement | Status | Evidence |
| :--- | :--- | :--- |
| Apify Instagram & TikTok scraping | ✅ Done | [apify_client.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/competitors/apify_client.py) connects to Apify actors with 12-account multi-token failover |
| Date-range filtering (Apify + Python) | ✅ Done | [apify_client.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/competitors/apify_client.py) `_filter_by_date_range()` enforces UTC day boundaries |
| Gemini competitive summary generation | ✅ Done | [competitor.py:112-131](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/agents/competitor.py#L112-L131) generates structured executive summary |
| Own-account scraping reuses competitor function | ✅ Done | `fetch_own_account_posts()` wraps `fetch_competitor_posts()` with no logic duplication |
| Competitor ingest pipeline | ✅ Done | [ingest_competitor.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/competitors/ingest_competitor.py) ingests posts, extracts captions & categories |
| Live status strip & trigger UI | ✅ Done | [competitors/page.jsx](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/competitors/page.jsx) live status strip and manual trigger button |

---

### ✅ Phase 10 — Prediction Engine v1 (§15)

**Status: COMPLETE**

| Spec requirement | Status | Evidence |
| :--- | :--- | :--- |
| Percentile baseline (p25/p50/p75) | ✅ Done | [scorer.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/prediction/scorer.py) interpolated percentiles |
| Novelty penalty | ✅ Done | [scorer.py:76-80](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/prediction/scorer.py#L76-L80) 22% HIGH / 10% MODERATE penalty |
| Presenter uncertainty adjustment | ✅ Done | `presenter_signature.confidence_spread_multiplier` expands/narrows range |
| Timing fit scoring & parameter fix | ✅ Done | [timing.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/prediction/timing.py) fixed to real `content_type` |
| QC hard gate | ✅ Done | [scorer.py:61-62](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/prediction/scorer.py#L61-L62) |
| Gemini narrative | ✅ Done | [prediction.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/agents/prediction.py) |
| 4-Tier cascading comparable retrieval | ✅ Done | [orchestrator.py:480-575](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/worker/orchestrator.py#L480-L575) matches `platform` + `content_type` + `product_category` |
| Full database persistence | ✅ Done | Writes to `prediction_runs`, `prediction_features` (dynamic weights), and `prediction_comparables` (top 15 capped) |
| Pool contamination guard | ✅ Done | [run_scraper.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/scrapers/run_scraper.py) dynamic own handle check |
| Schema migration 003 | ✅ Done | [migration_003](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/db/migration_003_product_category_columns.sql) adds `product_category` and widens `confidence_range_width` to `NUMERIC(12, 2)` |

---

### ✅ Phase 11 — What-If / Counterfactual Simulation (§16, §19)

**Status: COMPLETE**

| Spec requirement | Status | Evidence |
| :--- | :--- | :--- |
| Pure-function WhatIfSimulator | ✅ Done | [what_if.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/prediction/what_if.py) (`WhatIfSimulator` strictly typed with `ComparablePoolsResult`) |
| 5 Simulation Scenarios | ✅ Done | Presenter Swap, Hook/Novelty Variant, Timing Shift, Platform Shift, and Format Shift |
| Pre-Production Planning Mode | ✅ Done | `create_preproduction_baseline` + `run_preproduction_simulation` (Zero-video cold planning) |
| Shared Parity Test Vectors | ✅ Done | [what_if_vectors.json](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/shared/test_vectors/what_if_vectors.json) with exact percentiles |
| Server-side JS Engine | ✅ Done | [whatIfEngine.js](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/lib/whatIfEngine.js) 100% mathematical parity with Python |
| Database Migration 004 | ✅ Done | [migration_004](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/db/migration_004_what_if_support.sql) adds nullable `video_id`, widened `run_type`, `scenario_name`, `scenario_params`, `presenter_spread_multiplier`, `is_new_presenter` |
| What-If API Route | ✅ Done | [api/what-if/route.js](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/api/what-if/route.js) (GET options + POST simulation & persistence) |
| Report Endpoint Context | ✅ Done | [api/analyze/[jobId]/report/route.js](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/api/analyze/%5BjobId%5D/report/route.js) exposes pools & 3-way legacy fallback |
| Glassmorphic Interactive Simulator UI | ✅ Done | [WhatIfSimulator.jsx](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/components/WhatIfSimulator.jsx) embedded in Analyzer & Pre-Production modal |
| Full Cross-Environment Test Coverage | ✅ Done | Python pytest (46/46 passed), Node.js test runner (6/6 passed), Next.js production build (`npm run build` compiled 8/8 routes cleanly) |

---

### ✅ Phase 12 — Prediction Feedback & Calibration (§17)

**Status: COMPLETE**

| Spec requirement | Status | Evidence |
| :--- | :--- | :--- |
| Video-to-Post Linking & Deduplication | ✅ Done | [migration_005](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/db/migration_005_prediction_feedback_and_calibration.sql) + [link-post/route.js](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/api/prediction/link-post/route.js) + [unlink-post/route.js](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/api/prediction/unlink-post/route.js) |
| 4-Checkpoint Tracking Schedule (`24h`, `72h`, `7d`, `30d`) | ✅ Done | [feedback.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/prediction/feedback.py) (`CHECKPOINTS = ("24h", "72h", "7d", "30d")`) + [single_post.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/scrapers/single_post.py) |
| 3-Tier Cascading Calibration Engine | ✅ Done | [calibration.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/prediction/calibration.py) (`fetch_calibration_factor` with `'__ALL__'` sentinel and `sample_count >= 5` gating threshold) |
| Scorer & What-If Calibration Integration | ✅ Done | [scorer.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/prediction/scorer.py) + [orchestrator.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/worker/orchestrator.py) + [whatIfEngine.js](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/lib/whatIfEngine.js) |
| PostLinkingPanel & DiagnosticBreakdownModal UI | ✅ Done | [PostLinkingPanel.jsx](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/components/PostLinkingPanel.jsx) + [DiagnosticBreakdownModal.jsx](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/components/DiagnosticBreakdownModal.jsx) + Analyzer / Dashboard integration |
| 5-Way Diagnostic Breakdown | ✅ Done | Presenter Tier, Novelty Risk, Format, Timing Fit, and Platform dimensions with live MAPE |
| Full Automated Test Coverage | ✅ Done | Backend pytest (51/51 passed), Frontend Node.js tests (7/7 passed), Next.js production build (`npm run build` compiled 8/8 routes cleanly) |

---

### ✅ Phase 13 — Competitor Ad Monitoring & YouTube-via-Apify (§18)

**Status: COMPLETE**

| Spec requirement | Status | Evidence |
| :--- | :--- | :--- |
| Meta Ad Library scraper (`apify/facebook-ads-scraper`) | ✅ Done | [apify_client.py:246-310](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/competitors/apify_client.py#L246-L310) `fetch_competitor_ads()` with Meta Ad Library normalization |
| TikTok Ad Library scraper (`brilliant_gum/tiktok-ads-library-scraper`) | ✅ Done | [apify_client.py:312-360](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/competitors/apify_client.py#L312-L360) dual-source Creative Center & EU DSA scraper normalization |
| Strict Nullable Estimate-Field Policy | ✅ Done | `reach_estimate`, `spend_range`, and `budget_tier` strictly preserved as null when undisclosed |
| Dedicated `competitor_ads` table & schema | ✅ Done | [migration_006](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/db/migration_006_competitor_ads_and_youtube.sql) and [supabase_schema.sql](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/db/supabase_schema.sql) with performance indexes |
| YouTube-via-Apify & Dynamic Shorts Derivation | ✅ Done | [apify_client.py:200-245](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/competitors/apify_client.py#L200-L245) `streamers/youtube-scraper` integration; persists `duration_seconds` and derives `is_short = duration_seconds <= 180` at read time |
| 3-Point Data API Duration Parity | ✅ Done | [scrapers/youtube/api.py:30-100](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/scrapers/youtube/api.py#L30-L100) requests `contentDetails` and parses ISO8601 duration to seconds |
| 12-Account Apify Multi-Token Pool & Failover | ✅ Done | [apify_client.py:30-110](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/competitors/apify_client.py#L30-L110) targeted plain-file `.env` parsing with automatic 429/quota failover runner |
| Settings UI 12-Slot Configuration | ✅ Done | [settings/page.jsx](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/settings/page.jsx) + [api/settings/keys/route.js](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/api/settings/keys/route.js) |
| Tabbed Competitor Intelligence UI | ✅ Done | [competitors/page.jsx](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/competitors/page.jsx) Organic Feed (YouTube Shorts badges) + Ad Intelligence Dashboard |
| Automated Test Verification | ✅ Done | [test_phase13_ads_and_youtube.py](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/tests/test_phase13_ads_and_youtube.py) (9/9 passed); 60/60 backend tests passed; `npm run build` compiled 8/8 routes cleanly |

---

### ⬜ Phase 14 — Prediction v2 ML Layer (§18b)

**Status: EXPLICITLY DEFERRED — Post-V1 ML Graduation**

> **What this is:** The planned evolutionary upgrade from V1's statistical/heuristic retrieval formulas to a trained supervised machine learning regression pipeline (e.g., LightGBM, XGBoost, CatBoost, or multimodal neural regression) once a rich, real-world labeled dataset has accumulated.

#### 1. Why V1 Uses Deterministic Statistical Modeling (The Cold-Start Solution)
- Machine learning models require hundreds to thousands of verified, labeled training samples to generalize effectively without severe overfitting.
- On Day 1 with an empty database, a pure ML model cannot predict performance reliably.
- V1 (Phases 10–12) solves this cold-start problem using **deterministic statistical retrieval**: calculating percentiles ($P_{25}, P_{50}, P_{75}$) from comparable historical post pools and applying mathematically bounded modifiers (novelty penalty, presenter uncertainty spreads, timing curve fit, and 3-tier cascade feedback calibration). This delivers transparent, accurate forecasts from Day 1 even with only 5–10 historical videos.

#### 2. How V1 Harvests the Training Dataset for V2 ML
- Phase 12's `prediction_actuals` table continuously and automatically logs real-world post performance at 4 scheduled checkpoints (`24h`, `72h`, `7d`, `30d`).
- Every linked post logged over time creates a verified training row pairing rich video features with ground-truth view counts and engagement rates.

#### 3. Prediction v2 ML Pipeline Architecture
- **Tabular & Technical Video Features:** Duration, aspect ratio, frame resolution, scene cut frequency, camera motion energy (zoom/pan/shake), audio loudness (LUFS), speech-to-duration ratio, and hook timing.
- **Multimodal Semantic Embeddings:** High-dimensional text embeddings extracted from Whisper transcriptions (via Gemini / sentence-transformers) capturing hook structure, narrative style, value proposition, and call-to-action phrasing.
- **Audience & Context Signals:** Presenter cluster ID, product category, content type, upload day/hour timing bucket, and novelty score vs. recent catalog.
- **Target Quantile Regression:** LightGBM / Gradient Boosting models trained with asymmetric pinball loss for $\alpha = 0.25, 0.50, 0.75$ to predict $P_{25}$, $P_{50}$ (median), and $P_{75}$ views directly, ensuring confidence intervals capture tail-risk distribution.
- **Hybrid Inference & Fallback Guarantee:** When predicting a new video, if category sample count is below the minimum ML training threshold or model confidence is low, the engine automatically falls back to the V1 statistical retrieval predictor.

---

## Roadmap Status

1. **Phases 0–13:** **100% COMPLETE & VERIFIED IN PRODUCTION CODEBASE.**
2. **Phase 14: Prediction v2 ML Layer** — Post-V1 ML graduation (deferred until sufficient labeled data is collected from production publish cycles).
