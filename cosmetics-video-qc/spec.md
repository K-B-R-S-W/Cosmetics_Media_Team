# Cosmetics.lk Video Analyzer & Content Intelligence — Master Spec v1

Consolidates: the architecture design session, `implementation-plan_v1.md`, the
audio/music gap-closure doc (Round 3/"v6 final"), and the MarketMirror merge
decisions. This supersedes all prior partial specs. Where sources conflicted,
the resolution and its reason are stated explicitly.

---

## 1. Purpose

Rebuild `cosmetics-video-qc` into a production system that doesn't just flag
technical/brand problems in a video — it understands the video, compares it
against Cosmetics.lk's own history and competitor content, evaluates
presenter/content patterns, and produces a confidence-aware performance
forecast.

```text
Upload video
    ↓
Select target platform(s)
    ↓
QC + Content Understanding
    ↓
Own-content + Competitor Intelligence
    ↓
Prediction (only after Must-Fix findings are cleared)
    ↓
Final recommendations
```

Prediction is an internal stage of Analyzer, not a separate mandatory
workflow — but What-If scenario building can be started with or without an
uploaded video, so it isn't boxed in by "Analyzer requires a video."

---

## 2. Sidebar (final)

```text
Dashboard
Analyzer
Competitor Intelligence
Settings
```

No separate Prediction page. No separate Scraper Status page (lives inside
Competitor Intelligence). No login.

- **Dashboard** — content-intelligence overview: own performance trends, top
  posts, Analyzer health, prediction-vs-actual calibration, competitor pulse,
  talent leaderboard.
- **Analyzer** — the core workflow: upload → QC → intelligence → prediction →
  recommendations. Also hosts What-If simulation.
- **Competitor Intelligence** — competitor benchmarks, trend feed, post
  explorer, scraper status strip. Sourced via MarketMirror's existing
  Instagram/TikTok data (see §9).
- **Settings** — brand rules, platform thresholds, competitor/own-account
  registries, API keys, cost controls — all DB-backed forms, no JSON editing.

---

## 3. Target Architecture

```text
                         NEXT.JS APPLICATION
                              (Vercel)
                                  │
                                  ▼
                             SUPABASE
                 ┌─────────────────────────────────┐
                 │ PostgreSQL                       │
                 │ Storage (videos/frames/reports)  │
                 │ Realtime                          │
                 │ Job queue (analysis_jobs)         │
                 │ Config / rules / feature store    │
                 └────────────────┬─────────────────┘
                                  │
                                  ▼
                      AWS EC2 t3.small — Python worker
                              (systemd)
                                  │
                         Analysis Orchestrator
                                  │
         ┌────────────────────────┼────────────────────────┐
         ▼                        ▼                        ▼
  Deterministic Core       Multimodal AI            Intelligence Layer
  ──────────────────       ───────────────           ──────────────────
  FFmpeg                   Gemini 3.7 Flash          Similarity/Novelty
  OpenCV (motion/blur)     Whisper large-v3          Presenter clustering
  Audio (LUFS/silence)     YAMNet (music position)    Competitor context
  Scene detection          ACRCloud → SongFinder       Historical features
                                  │                        │
         └────────────────────────┼────────────────────────┘
                                  ▼
                            Evidence Fusion
                                  ▼
                               QC Judge
                                  │
                        ┌─────────┴─────────┐
                        │                   │
                     MUST FIX             PASS
                        │                   │
                  Locked — no forecast   Prediction Engine
                                            │
                               ┌────────────┼─────────────┐
                               ▼            ▼             ▼
                           Retrieval     Features    Counterfactuals
                               │            │             │
                               └────────────┼─────────────┘
                                            ▼
                                      Calibration
                                            ▼
                                        Final Report
```

**Key production disciplines:**
- Worker runs as a `systemd` service (auto-restart on crash/reboot).
- Supabase service-role key lives server-side only (Next.js server routes +
  EC2 env) — never shipped to the browser. Since there's no login, this key
  is the actual gatekeeper.
- Job states: `queued / running / waiting / completed / failed / cancelled`,
  every job carries stage/progress, survives browser refresh/disconnect.

---

## 4. Provider Strategy (final, cost-driven)

| Provider | Role | Reason |
|---|---|---|
| **Gemini 3.7 Flash** | Primary multimodal reasoning + OCR + video understanding | Verified GA model, natively supports video input; R&D confirmed it's the only one of the three tested (Gemini 3.7 Flash / 3.1-pro-preview / Qwen) that correctly catches short zoom events with reference-point evidence. |
| **Qwen** | Dropped, infra removed | Self-hosted (Kaggle GPU) was free for R&D, not free in production. The Kaggle T4x2 server + ngrok tunnel are decommissioned (confirmed unused). The R&D work wasn't wasted — it did its job proving Gemini 3.7 Flash is sufficient. |
| **TwelveLabs** | Parked | Different purpose than core Analyzer QC (not yet defined). Provider-interface pattern keeps the door open without a live integration today. |
| **FFmpeg / OpenCV** | Deterministic core | Motion math, blur/sharpness, scene detection stay deterministic — never let an LLM be the only source of an objective fact. |
| **Whisper large-v3 (Groq)** | Transcription | Auto-detect + language hint; Sinhala/English/Tamil + code-switched support, validated via 20-clip multilingual benchmark. |
| **YAMNet** | Music position detection | Scans full audio track, no fixed-position assumption; validated against real footage. |
| **ACRCloud → SongFinder (RapidAPI)** | Music recognition, primary → fallback | Both verified working end-to-end on real Cosmetics.lk footage. `UNKNOWN` state never auto-becomes a licensing claim. |

Provider interfaces (`VisionProvider`, `OCRProvider`, `TranscriptionProvider`,
`MusicRecognitionProvider`) stay abstracted even with one active
implementation, so nothing above is a hard dependency baked into business
logic.

**Note:** the plaintext credentials found in the validation notebook were
confirmed fake/test values, not live keys — no rotation needed. Still worth
keeping real secrets out of notebooks going forward as a habit, not because
this specific instance was a live exposure.

---

## 5. Phase 0 — Repository Reset & Baseline Audit

- Freeze current `cosmetics-video-qc` as a reference tag.
- Remove `ingestion/` (dead Excel-era code — confirmed unreferenced by
  `app.py`, and it inserts into tables `migrate_v4.py` already drops).
- Classify every existing module: `KEEP / REFACTOR / REPLACE / REMOVE / PARK`.
- Remove the Kaggle Qwen-hosting setup entirely (T4x2 server, ngrok tunnel,
  `ngrok_url.txt`) — confirmed no longer used, matches Qwen being dropped
  as a production provider.
- Archive (don't delete) `stage2c_gemini_rawvideo.py` and the diagnostic
  probe tooling (`camera-probe-test`, one-off frame-extraction snippets) —
  this is where the camera-motion fix (see §8) was actually derived and
  verified; keep as reference/regression documentation, not live tooling.
- `stage2b_twelvelabs_dry_run.py` stays parked as-is (TwelveLabs itself is
  parked, not removed) — note its `CAMERA_FOCUS_PROMPT` copy is now out of
  sync with the production version (missing the Example 9 fix, see §8);
  low priority since it isn't in the active path.
- Classify remaining modules: `KEEP / REFACTOR / REPLACE / REMOVE / PARK`.
- Move all secrets out of source/`.env` files that could be committed.

---

## 6. Phase 1 — Cloud Foundation (Supabase)

### Core analysis tables
`videos`, `analysis_jobs`, `analysis_stages`, `classifications`, `findings`,
`reports`, `evidence`, `analysis_artifacts`

### Platform/configuration tables
`platforms`, `platform_rules`, `brand_rules`, `settings`, `own_accounts`,
`competitors`, `model_providers`

### Historical content tables
`own_posts`, `competitor_posts`, `post_metrics`, `content_features`,
`content_embeddings`, `presenter_clusters`, `presenter_performance`

### Prediction tables
`prediction_runs`, `prediction_features`, `prediction_results`,
`prediction_comparables`, `prediction_actuals`, `prediction_calibration`

### System tables
`scraper_runs`, `usage_events`, `error_events`, `config_change_audit`

### Storage buckets
`videos/`, `frames/`, `reports/`, `exports/` — avoid long-lived artifacts on
EC2 local disk.

**Exit criteria:** schema deployed, buckets available, worker can claim and
complete a test job, job survives UI refresh/reconnect.

---

## 7. Phase 2 — Worker & Orchestration

```text
worker/
  runner.py
  queue.py
  job_claim.py
  orchestrator.py
  stage_runner.py
  retry.py
  heartbeat.py
  providers/
  cost_router.py
```

Job claiming/locking, heartbeats, exponential-backoff retry, stage-level
retry where safe, idempotent stage execution, temp-file cleanup, automatic
restart via `systemd`.

**Exit criteria:** a job can be started from the frontend, continue while
the browser is closed, and reopen with full state later.

---

## 8. Phase 3 — Video Preprocessing Core (deterministic)

- **FFmpeg:** validate media, extract metadata, generate representative
  frames + scene-change candidates, extract audio.
- **OpenCV:** frame sharpness/blur score, optical flow, camera
  movement/shake metrics, basic composition measurements.
- **Blur/sharpness rule — calibrated via AI-consensus, not manual labeling.**
  No human labels clips. Instead, a 3-layer adjudication pattern:
  ```text
                      Video
                        │
              ┌─────────┴─────────┐
              │                   │
           OpenCV               Gemini
      (measurement: score,    (interpretation: real
       vs. threshold)          blur vs. intentional softness)
              │                   │
              └─────────┬─────────┘
                         ▼
                    Agreement?
                    /        \
                  YES         NO
                   │           │
                   │      Judge Agent (Gemini, targeted prompt:
                   │      given OpenCV score + threshold + Gemini's
                   │      reasoning + reference frames, decide
                   │      genuine defect vs. intentional)
                   │           │
                   └─────┬─────┘
                         ▼
                Final classification + confidence
  ```
  - Judge fires **only on disagreement** — never a third vote, never invoked
    when OpenCV and Gemini already agree. Keeps cost low (same
    cheapest-first-then-fallback discipline as the music-provider chain)
    and avoids diluting a real signal into a majority vote.
  - **Honest limitation:** since Gemini 3.7 Flash is the sole provider, the
    Judge is the same model family as the interpretation layer — this is
    AI-consensus calibration, not independently verified ground truth.
    Acceptable for a production analyzer; must not be represented as
    benchmarked accuracy.
  - Judge-resolved decisions (with structured reason + evidence) become the
    calibration data used to tune the OpenCV threshold — e.g. a case where
    OpenCV flags `score 42 < threshold 60` but the Judge rules "intentional
    softness" is itself a data point pulling the threshold down.
  - **Reusable pattern:** the same measurement → interpretation → judge
    shape applies to camera-motion and effects classification too, not
    just blur — one adjudication mechanism, not a bespoke process per
    category.
- **Effects classification:** folded into the existing Visual/Gemini call as
  a `detected_effects` field (motion blur, speed ramp, transition, zoom,
  camera movement, intentional blur) — not a 9th separate API call. Judge
  cross-references against blur findings by timestamp overlap.
- **Camera motion status: resolved and verified in production, not just
  R&D.** The zoom-out miss traced to two distinct causes, both fixed:
  1. **Sampling density** — fast (~0.2s) zoom-outs need `fps=24` to have a
     frame anywhere near the event to anchor on; the prior ~1fps default
     was too sparse.
  2. **A misclassification bug that was silently swallowing nearby real
     events** — an editorial same-scene transition (zoom+white-flash cut
     between two takes) was being misread as physical camera motion.
     Fixed via `CAMERA_FOCUS_PROMPT` Example 9 (a flash-cut between two
     takes of the same setting is a shot boundary, not `CAMERA` motion,
     even when the setting looks continuous). Fixing this also freed the
     model to correctly catch the real zoom-out in the same window that
     the misclassified transition had been interfering with.
  - **Confirmed on the actual production pipeline**, unchanged 12s
    window/3s overlap, `model=gemini-3.7-flash`, `fps=24`: all four
    ground-truth events (two zoom-ins, the excluded editorial transition,
    the zoom-out) check out, with `FOCUS: motion_blur` correctly
    co-flagged on the zoom-out. Window-size tuning turned out unnecessary
    once the misclassification was fixed.
  - **`fps=24` is now `camera-chunked`'s default** (decided this session,
    trading ~$0.032/run for reliable fast-event capture instead of it
    being opt-in only).
  - **Two small follow-ups, not blockers:** fix the stale docstring (still
    references `gemini-3.1-pro-preview`; `DEFAULT_MODEL` is actually
    `gemini-3.7-flash`); `CAMERA_LINE_RE`'s bullet/dash-parsing strictness
    (dropping windows using `*`/em-dash/en-dash formatting) is a separate,
    still-open issue from this fix and needs its own pass.

**Exit criteria:** stable `PreprocessorOutput` object per video.

---

## 9. Phase 4 — Speech & Music Pipeline

### Transcription
`whisper-large-v3` via Groq, auto-detect + language hint, word/segment
timestamps, confidence. Validated against a 20-clip Sinhala/Tamil/English +
code-switched benchmark.

### OCR
Primary: Gemini 3.7 Flash multimodal OCR. Optional fallback: dedicated OCR
provider if confidence is insufficient. Normalized output: `text`,
`bounding_box`, `confidence`, `timestamp`, `source`.

### Music detection & recognition (verified working, real spec)

```text
Video → full-audio extraction → YAMNet music-segment detector →
candidate music regions → best candidate sample(s) →
ACRCloud (primary) → no usable match → SongFinder (fallback) →
still no match → UNKNOWN
```

- Full track scanned, no fixed-position assumption; zero, one, or multiple
  music segments possible.
- `music_status = "no_music_detected"` skips provider calls entirely (cost
  control).
- Candidate ranking: music confidence → continuous-music duration → low
  speech dominance → usable duration → position as tie-breaker only.
- Unified internal result model regardless of provider — explicit states
  `no_music_detected / identified / unknown / provider_error`. A provider
  error must never silently collapse into `unknown`.
- New finding category `music`: informational for detected/identified,
  informational (not defect) for `unknown`, licensing warning only once a
  real approved-registry exists (never created merely from `UNKNOWN`).
- Module structure:
  ```text
  music/
    detector.py       — audio extraction, YAMNet scan, candidate segments
    models.py          — normalized segment/result models, status enums
    orchestrator.py     — ranking, provider ordering, fallback, retry limits
    providers/
        acrcloud.py
        songfinder.py
  ```
- Kept explicitly separate from `agents/sound.py` (TikTok trend/frequency
  intelligence from scraped posts) — different responsibility, may combine
  in a future recommendation feature.
- **Out of scope V1:** lyric transcription/licensing, source separation,
  automatic copyright conclusions, AI-generated song recommendations without
  a real catalog.
- **V2 (not scheduled):** similarity-based alternative-track suggestions
  (Similar / Trending / Safe Alternative categories) — needs a real
  royalty-free catalog first.

**Exit criteria:** entire track scanned; no-music videos generate zero
external provider calls; both providers normalized into one result model;
`UNKNOWN` never auto-becomes a licensing defect; credentials from
env/secrets only; request counts and failures logged.

---

## 10. Phase 5 — Multimodal Understanding (Gemini)

Extract, with structured JSON schema validation (raw model output preserved
separately, never depend on free-form text alone):

- **Content:** type, topic, product, message, target audience, format,
  hook, CTA, emotional/creative angle.
- **Visual:** presenter/person presence, product visibility, scene
  structure, visual style, text overlays, transitions, lighting,
  composition.
- **Audio/speech:** transcript meaning, speech clarity, claims, CTA wording,
  pacing.
- **Social structure:** first value/message appearance, hook strength,
  narrative progression, payoff, ending quality.

---

## 11. Phase 6 — Evidence Fusion & QC Judge

Core Analyzer intelligence layer. Combine deterministic evidence + AI
semantic evidence + rules/configuration + confidence — never let an LLM be
the sole source of an objective fact.

### Finding schema
`id, title, severity, timestamp_start, timestamp_end, description, evidence,
source(s), confidence, rule_id, recommendation`

### Severity
- **MUST FIX** — incorrect price, high-risk prohibited claim, severe audio
  problem, critical safe-zone violation, unreadable critical text, incorrect
  product ID.
- **RECOMMENDED** — weak hook, poor pacing, CTA placement, music competing
  with speech, visual clutter.
- **STRATEGIC** — content-angle opportunity, competitor gap, trend
  opportunity, stronger-hook suggestion, format improvement.

### Prediction gate (hard block, decided this session)

```text
Any unresolved MUST FIX?
     │
   YES → prediction locked entirely, report shows "Resolve N Must-Fix
         issues to unlock prediction" instead of a forecast
     │
    NO → worker auto-queues the Prediction job
```

Recommended/Strategic findings never block prediction.

---

## 12. Phase 7 — Content Similarity & Novelty Engine

Determines whether a new video is duplicate / near-duplicate / semantically
repetitive / visually repetitive / strategically fresh, compared against own
recent posts, own historical posts, and competitor posts.

- **Exact duplication:** SHA-256. **Near-duplicate:** perceptual
  fingerprint. Exact duplicates offer report reuse with an explicit re-run
  override; analysis version stored per report.
- **Feature families:** semantic similarity, visual similarity, product
  overlap, presenter overlap, format similarity, hook similarity, topic
  similarity, CTA similarity.
- **Output example:**
  ```text
  Novelty score: 31/100
  Repetition risk: HIGH
  Closest own post: 8 days ago
  Similarity: 91%
  ```
- Novelty/repetition score becomes a direct Prediction feature (freshness
  penalty on the forecast, flagged in the narrative).

---

## 13. Phase 8 — Presenter / Talent Signature (v1)

```text
Face/person detection → face embedding/visual signature → clustering →
Presenter Cluster
```

Anonymous cluster IDs — no real-world identity lookup required.

**Store per cluster:** post count, platforms, content types,
average/median performance, strongest formats, recent performance, sample
size, confidence.

**Prediction behavior:**
```text
Known high-performing presenter → stronger evidence, tighter range
Known weak/neutral presenter   → feature adjustment
New/unrecognized presenter     → wider uncertainty, explicitly flagged
                                  ("New presenter, no track record —
                                  prediction range is wider than usual")
```

Feeds the Dashboard's talent leaderboard and the What-If "swap presenter"
scenario dimension.

---

## 14. Phase 9 — Competitor Intelligence Integration (MarketMirror)

**Status: effectively complete.** "Currently CC" = **MarketMirror**, confirmed
via its own README. A file-level audit against the actual codebases (not
just the plan) found this is much further along than assumed — most of the
integration already happened in an earlier session.

### What was found already done
- `competitors/apify_client.py` already scrapes Instagram/TikTok via Apify
  and normalizes directly into the real `competitor_posts` schema — no
  adapter/unpacking layer needed, unlike the originally-planned
  `raw_posts`/`raw_videos` JSON-unpacking approach.
- `agents/competitor.py` is an explicitly documented port of MarketMirror's
  `build_run_analysis_markdown` + Gemini executive-summary logic
  (`instagram_analysis.py` / `infrastructure/gemini_service.py`), adapted to
  this project's schema and its `agents/base.py::call_gemini` wrapper — and
  genuinely improved on the source: it reads the **current state of every
  account** rather than being tied to MarketMirror's single dated
  "comparison run" concept.
- Own-account scraping already reuses the identical competitor-scraping
  function (`fetch_own_account_posts`), no duplicated logic.

### The one real gap — closed this session
MarketMirror supported `from_date`/`to_date` filtering (Apify-side hint +
precise Python-side re-filter); the ported version didn't. Now added to
`fetch_competitor_posts` / `fetch_own_account_posts`, same two-layer
approach: Instagram gets an `onlyPostsNewerThan` Apify hint (no TikTok
actor equivalent exists, so none was invented), both platforms get an
inclusive-UTC-day Python re-filter on the normalized `posted_at` field.
Unparseable timestamps are kept rather than silently dropped.

### Explicitly out of scope (unchanged)
MarketMirror's price/catalog-monitoring capability (`Competitor`,
`MatchResult`, `ComparisonRun`, `CompetitorDiscovery`, `routes/query.py`'s
SERP-driven query generation — confirmed this is part of the
price-discovery feature, not a competitor-intelligence chat tool). Its
login (`/login`, `ProtectedRoute`) — stripped, matches platform-wide "no
login." Its Vite/React frontend — not carried over, all UI is Next.js.

### What's left
Nothing at the scraping/analysis-logic level. Remaining Phase 9 work is UI
only: build the Next.js Competitor Intelligence page (§21) against data
this pipeline already produces.

**Next-level (later):** run the same feature extraction used for own
content on competitor video media when available, for genuine creative
benchmarking instead of metrics-only comparison.

---

## 15. Phase 10 — Prediction Engine v1

The existing percentile scorer is the baseline, not the final architecture.

### Inputs
- **Video features:** platform, duration, content type, product, topic,
  hook, pacing, CTA, presenter, visual structure, audio characteristics,
  novelty, QC result.
- **Own history:** similar post performance, recent account performance,
  content-type performance, presenter performance, product/category
  performance.
- **Competitor data:** similar competitor posts, category benchmarks,
  competitive ceiling, recent breakout content.
- **Timing:** day/hour performance, recent posting cadence, content-type
  timing patterns.

### V1 method
```text
Candidate video → retrieve similar own/competitor posts →
weighted performance distribution → apply evidence/features →
p25 / p50 / p75 → confidence
```

Gemini never invents the numeric forecast — it receives the evidence and
explains it in natural language.

### Analyzer report display (per platform tab, gated on QC pass)
```text
Expected range
Confidence
Own benchmark
Competitor benchmark
Key positive/negative signals
Timing recommendation
```

---

## 16. Phase 11 — What-If / Counterfactual Simulation

Lives inside Analyzer, not a separate sidebar item. A scenario can be
created from an already-analyzed video, or manually for pre-production
planning (no video required).

**Inputs:** platform, content type, presenter, product/category, target
date/time, creative format.

**Example output:**
```text
Current version:       22K–41K
Alternative presenter:  27K–49K
Alternative hook:      29K–46K
```
Scenario estimates, not guarantees.

---

## 17. Phase 12 — Prediction Feedback & Calibration

After publishing, collect actual results at checkpoints: 1h / 6h / 24h /
72h / 7d — views, likes, comments, shares, saves where available,
engagement rate. Compare predicted vs. actual, track forecast error over
time. Use these observations to improve model weights and eventually
graduate to an ML model once enough labeled data exists.

---

## 18. Phase 13 — Competitor Ad Monitoring & YouTube-via-Apify Integration

### 1. Competitor Ad Creative & Activity Monitoring
Scrapes and monitors competitor paid advertising across Meta (Facebook/Instagram Ads Library via `apify/facebook-ads-scraper`) and TikTok (TikTok Ads Library / Creative Center via `brilliant_gum/tiktok-ads-library-scraper`).
- **Scope & Framing:** Creative angle, active duration, hook/CTA patterns, format analysis, and reach estimates when disclosed by platforms. Real spend data is captured when available (EU DSA / political disclosures / TikTok Creative Center tiers) and left nullable otherwise.
- **Data Persistence:** Dedicated `competitor_ads` table storing `id, competitor_name, platform, ad_archive_id, source, ad_text, ad_format, cta_text, publisher_platforms, is_active, start_date, end_date, reach_estimate, spend_range, budget_tier, country_captured, creative_urls, ad_detail_url, captured_at`.
- **UI:** Embedded within Competitor Intelligence view to track competitor creative campaigns and ad hooks.

### 2. YouTube-via-Apify Integration
Replaces/upgrades direct YouTube Data API scraping with the category-leading `streamers/youtube-scraper` actor.
- Ingests channel URLs, search terms, and playlists without manual channel ID resolution.
- Captures video `duration` directly, enabling automatic Shorts (<= 180s) vs long-form segmentation into `own_posts` and `competitor_posts` (`duration_seconds INTEGER`).

---

## 18b. Phase 14 — Prediction v2 ML Layer (Post-V1 ML Graduation — Deferred)

### Overview & Evolution from V1 to V2
- **V1 Architecture (Phases 10–12):** Deterministic statistical percentile retrieval ($P_{25}, P_{50}, P_{75}$) combined with mathematical modifiers for Novelty/Repetition penalties, Presenter uncertainty spreads, Timing fit curves, and 3-tier cascade error calibration multipliers.
  - *Why V1 uses statistical retrieval:* Solves the cold-start problem. Works transparently on Day 1 with zero model training requirements, even with only 5–10 historical benchmark videos.
- **V2 ML Architecture (Phase 14):** Supervised machine learning regression models (e.g., LightGBM / XGBoost / CatBoost or multimodal deep regression networks) trained directly on real-world post performance outcomes.

### Why It Is Deferred (Post-V1 ML Graduation)
- Supervised ML models cannot be trained effectively with a dozen data points without severe overfitting.
- Phase 12 (`prediction_actuals`) acts as the automated data pipeline that continuously logs 24h, 72h, 7d, and 30d actual post metrics.
- Once several hundred labeled post-publish performance actuals are collected, the system graduates to the Phase 14 ML pipeline.

### Machine Learning Pipeline Specifications
1. **Feature Engineering & Multimodal Signals:**
   - **Tabular & Technical Video Features:** Duration, aspect ratio, frame resolution, scene cut frequency, camera motion energy (zoom/pan/shake), audio loudness (LUFS), speech-to-duration ratio, and hook timing.
   - **Multimodal Semantic Embeddings:** High-dimensional text embeddings extracted from Whisper transcriptions (via Gemini semantic embeddings) capturing hook structure, narrative style, value proposition, and call-to-action phrasing.
   - **Audience & Context Signals:** Presenter cluster ID, product category, content type, upload day/hour timing bucket, and novelty score vs. recent catalog.
2. **Model Training & Loss Function:**
   - **Multi-Quantile Regression:** LightGBM / Gradient Boosting models trained with pinball loss for $\alpha = 0.25, 0.50, 0.75$ to predict $P_{25}$, $P_{50}$ (median), and $P_{75}$ views directly, ensuring confidence intervals capture tail-risk distribution.
   - **Target Variable:** Log-transformed view counts $\ln(\text{views} + 1)$ and engagement rate at 24h, 72h, 7d, and 30d checkpoints.
3. **Hybrid Inference & Fallback Guarantee:**
   - When running inference on a new video, the ML model generates predictions alongside a model uncertainty metric.
   - If the video belongs to a niche product category or format with sparse training data, or if prediction uncertainty exceeds a defined threshold, the engine automatically falls back to the V1 statistical retrieval predictor.

---

## 19. Analyzer UI

### Upload
Drag/drop, file validation, thumbnail/preview, duration/resolution/aspect
ratio/file size shown immediately. Platform selection via multi-select
chips (`TikTok / Instagram / Facebook / YouTube` + `All Platforms`
shortcut) — at least one required.

### Progress
Real pipeline stages, not a fake spinner — survives refresh:
```text
Uploading ✓ → Preprocessing ✓ → Transcription ✓ → Vision analysis →
QC judging ○ → Competitive analysis ○ → Prediction ○ → Final report ○
```

### Report (per ticked platform, separate tab)
- Executive verdict: `READY / NEEDS FIXES / STRATEGIC REVIEW`
- Summary cards: Must Fix / Recommended / Strategic counts, prediction
  status, confidence
- Interactive filmstrip with finding markers
- Findings: severity, timestamp, problem, why it matters, recommended fix,
  confidence, evidence
- Video understanding: content type, product, presenter, hook, CTA, key
  message
- Competitive context: similar own content, similar competitor content,
  what competitors do better, what Cosmetics.lk does better
- Prediction (shown only once QC gate clears)

---

## 20. Dashboard UI

Content Intelligence Dashboard, not a generic admin homepage:
- **Own performance:** monthly views/likes/engagement, posts published,
  platform breakdown
- **Analyzer health:** videos analyzed, Must-Fix rate, average QC score,
  recent analyses
- **Prediction performance:** predicted vs. actual, calibration/accuracy
  once sufficient data exists
- **Competitor pulse:** recent breakout competitors, biggest creative gaps,
  emerging formats
- **Talent:** presenter clusters, performance history

---

## 21. Competitor Intelligence UI

- **Benchmark overview:** competitor performance, own-vs-competitor,
  engagement benchmarks
- **Trend feed:** breakout posts, emerging formats, content themes
- **Post explorer:** filter by platform, competitor, content type, date,
  performance
- **Scraper status strip** (inside this page, not standalone): last run,
  current status, error/stale state, next run, manual trigger (rate-limited)

---

## 22. Settings UI

DB-backed forms, not JSON editing:
- **Brand:** name, allowed wording, forbidden claims, CTA rules,
  product/pricing rules
- **Platforms:** safe zones, hook windows, duration limits, audio
  thresholds, platform-specific rules
- **Competitors / Own accounts:** add/edit/deactivate, platform handles
- **AI/Providers:** active/fallback provider, model selection, feature
  toggles
- **Cost controls:** daily/monthly call limits, fallback thresholds, usage
  warnings
- **Integrations:** Gemini, Groq, Apify, ACRCloud, SongFinder, Supabase —
  masked fields, connection-test button
- **System:** retention, scheduling, worker settings

---

## 23. Motion / Interaction Design

Functional, not decorative: skeleton loading, stage-progress animation,
status transitions, chip-selection feedback, filmstrip marker animation,
report reveal transitions, success/error toasts. Never use animation that
delays work or hides system state.

---

## 24. Cost Controls

Free-tier-first deployment — implement before deep analysis ships:
- Track every external call: provider, model, tokens/frames where
  available, fallback invocation, estimated cost — this now explicitly
  includes ACRCloud/SongFinder usage alongside Gemini/Groq, one ledger.
- Optional daily/monthly budget thresholds.
- Never automatically fan out to every provider on every video — cheapest
  reliable provider first, fallback only on insufficient confidence.

---

## 25. Observability

Structured logs per stage: `job_id, video_id, stage, provider, model,
start_time, end_time, status, retry_count, error_code, estimated_cost`.
Basic alerts on repeated worker failure or scraper failure.

---

## 26. Security

No user login — accepted internal-tool risk, safe only as long as the app
is never network-exposed without this being revisited. All secrets
(Supabase service-role key, Gemini, Groq, Apify, ACRCloud, SongFinder)
stay server-side, never shipped to the browser.

---

## 27. Testing Strategy

- **Unit:** preprocessors, rule evaluation, severity logic, provider
  adapters, cost routing, similarity/novelty scoring, prediction/
  calibration calculations, music-pipeline segment merging/ranking/
  fallback ordering/error handling.
- **Integration:** full chain `upload → preprocess → AI → QC → prediction →
  report`; mocked-provider music paths (no music / ACRCloud match /
  ACRCloud-miss-then-SongFinder-match / both miss / provider error /
  multiple regions / music at start-middle-end).
- **Failure tests:** Gemini timeout/quota error, OCR failure, transcription
  failure, corrupt video, worker restart, browser refresh, duplicate job
  submission, Supabase temporary failure.
- **Golden-video evaluation set:** correct product text, safe-zone
  violation, poor audio, weak/strong hook, camera shake, repeated content,
  known/new presenter, competitor-like content. Evaluate structured
  outputs and key decisions, not exact LLM wording.
- **Real-media music acceptance set:** re-run whenever thresholds or
  provider logic change (full songs, speech-only, quiet background music,
  commercial song under speech, music at beginning/middle/end/transition,
  trending short snippets, difficult background sounds).
- CI (GitHub Actions): compile/import check + pytest (incl. music suite) +
  lint + migration/schema validation on every push; staging + production
  environments; deploy gated on a green, protected main branch. This is
  active near-term work, not gated on deferred items.

---

## 28. Definition of Done — V1

A media-team member can:

1. Open the web application.
2. Upload a video.
3. Select one or more platforms.
4. Leave the page or refresh the browser while analysis continues.
5. Return to the finished analysis.
6. See timestamped technical, visual, audio, brand, and content findings.
7. See own-content and competitor comparisons.
8. See presenter/talent context when enough data exists.
9. See content repetition/novelty information.
10. Have prediction automatically generated after QC passes.
11. See a confidence-aware performance range, not a fake exact number.
12. Understand why the prediction was made.
13. Be prevented from receiving a forecast while Must-Fix issues remain.
14. Export the final report.
15. Use Settings to change rules without editing source code.
16. See music detection/identification results with `UNKNOWN` never
    presented as a licensing conclusion.
17. See competitor benchmarks sourced from the merged MarketMirror data.

---

## 29. Deferred / Parked Features

- Deep SKU/product recognition and catalog matching within own videos
  (parked, discuss after test-version release).
- MarketMirror's price/catalog-monitoring capability (explicitly excluded
  from this merge).
- TwelveLabs integration (parked, different purpose, not yet defined).
- Qwen as a production provider (dropped — not free at production scale).
- Paid OCR as a default provider.
- Lyric transcription, source separation, automatic copyright/royalty
  conclusions, AI song recommendations without a real catalog.
- Full multi-user authentication/roles/audit log — revisit only if hosting
  posture changes.
- Native platform API integration (YouTube Analytics first, Instagram
  behind a permissions-gated adapter, TikTok excluded until an official
  owner-account product exists) — real external dependency, not cleared
  yet.
- Large-scale custom ML training before enough historical labels exist.

All of the above stay architecturally possible through the provider-
interface/adapter pattern even while inactive.

---

## 30. Recommended Build Order

### Milestone 1 — Foundation
Next.js shell · Supabase schema/storage · job queue · EC2 worker

### Milestone 2 — Analyzer MVP + quality foundation
Upload · platform selection · FFmpeg/OpenCV · blur/sharpness calibration
(15–20 labeled clips) · effects classification · platform-rule runtime
enforcement · Whisper v3 + multilingual benchmark · Gemini 3.7 Flash
integration · structured evidence schema · QC Judge · report UI ·
automated tests + CI from the start

### Milestone 3 — Data protection & music intelligence
Exact + near-duplicate detection with version-aware reuse · initial seed
scrape (10–20 posts/platform, own + competitor, existing Apify scraper) ·
music-segment detector (YAMNet) · ACRCloud integration · SongFinder
fallback · music orchestration + normalized result model + tests ·
analysis history view + PDF export extension

### Milestone 4 — Intelligence
Competitor Intelligence UI (backend/scraping already done, see §14) ·
similarity/novelty engine · presenter clustering

### Milestone 5 — Prediction
Comparable retrieval · percentile baseline · timing · competitor context ·
QC hard-gate · prediction report

### Milestone 6 — Advanced prediction
What-If · counterfactual simulation · actual-performance feedback ·
calibration

### Milestone 7 — Native intelligence (external-dependency gated)
Native insight schema/adapters · YouTube Analytics · Instagram owner
insights (pending permissions) · TikTok (pending official product) ·
prediction enrichment from native signals

### Milestone 8 — Production hardening
Cost controls (incl. music-provider usage) · retries · observability ·
security review (incl. ACRCloud key rotation) · golden tests · performance
testing

---

## 31. Immediate Next Tasks

```text
[X] ACRCloud credentials in test notebook — confirmed fake, no action needed
[X] Freeze existing cosmetics-video-qc baseline (tagged v0-baseline)
[X] Remove ingestion/ dead code
[X] Remove Kaggle Qwen-hosting setup (T4x2 server, ngrok tunnel) — unused
[X] Archive stage2c_gemini_rawvideo.py + diagnostic probe tooling as reference
[X] Create Next.js app shell (frontend/)
[X] Create Supabase project/schema (db/supabase_schema.sql)
[X] Create Storage buckets (videos, frames, reports, exports)
[X] Create analysis_jobs model (analysis_jobs + analysis_stages)
[X] Create EC2 worker skeleton (systemd: worker/cosmetics-analyzer-worker.service, runner.py)
[X] Create provider interfaces + CostRouter (worker/providers/base.py, cost_router.py)
[X] Blur/sharpness calibration — AI-consensus (OpenCV + Gemini + Judge
    Agent: preprocessor/consensus_judge.py)
[X] Camera motion (zoom-in/zoom-out) — resolved, verified in production
    pipeline at fps=24 (now default) + Example 9 prompt fix, see §8
[X] Fix stale camera-motion docstring (still references gemini-3.1-pro-preview)
[X] Fix CAMERA_LINE_RE bullet/dash-parsing strictness (permissive on em/en-dashes, spaces, and bullets)
[X] Port preprocessing pipeline (FFmpeg/OpenCV: preprocessor/opencv_motion.py, extract_frames.py)
[X] Implement Gemini 3.7 Flash adapter (agents/base.py, agents/event_extractor.py)
[X] Implement structured evidence schema + QC Judge (agents/judge.py)
[X] Build Analyzer UI (frontend/src/app/analyzer/page.jsx)
[X] Implement automatic QC → Prediction chain (hard gate: agents/judge.py, worker/orchestrator.py)
[X] Build music/ module (YAMNet + ACRCloud + SongFinder: music/)
[X] MarketMirror integration (audited — mostly already ported; date-range
    filtering was the one real gap, now closed in competitors/apify_client.py)
[X] Implement novelty/similarity engine (intelligence/similarity.py)
[X] Implement presenter signature/clustering (intelligence/presenter.py)
[X] Implement prediction v1 (prediction/scorer.py, prediction/what_if.py)
[X] Build report UI (frontend/src/app/analyzer/page.jsx)
[X] Add feedback/calibration tables (db/supabase_schema.sql, prediction/feedback.py, calibration.py)
[X] Add CI (GitHub Actions: .github/workflows/ci.yml) + testing suite (tests/)
```
