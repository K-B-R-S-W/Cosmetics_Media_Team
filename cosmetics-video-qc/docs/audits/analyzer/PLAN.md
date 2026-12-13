# Analyzer Page Redesign — Audit & Implementation Plan (Phase A)

- **Branch:** `feat/analyzer-redesign` (branched from `main` at `81d2867`, which includes `fix/checkpoint-health-merge`).
- **Scope of Phase A:** Read-only audit and plan only. No application code, migrations, env vars, or deploys changed.
- **Goal:** Redesign the Analyzer report page so any media-team member understands it at a glance in plain language, with statistically accurate wording, honest confidence/accuracy reporting, clear platform support, dark-theme continuity, full accessibility, and mobile support.


> **Status update (2026-12-12).** Several findings below were written before later work and are
> **already fixed in code**; do not re-report them without re-checking:
> - Forecast "Confidence 85 % / 75 %" is no longer shown on the Analyzer report.
> - The accuracy modal returns `mape: null` for 0 samples and shows "No linked posts yet" (`lib/calibrationSummary.js`, `lib/errorPct.js`; one shared `error_pct` rule, pinned by `shared/error_pct_cases.json`).
> - Fixed on branch `fix/analyzer-bug-pass`: black-frame false positive on logo end cards, range-end timestamps, ordered/readable Run details, AI-suggestion measured-facts gate, camera-shake rating, stage-aligned progress bar.
> - Still open by design: camera-shake cuts are assumptions (no labelled shaky clip); the exposure metric cannot tell a white product from overexposure (it reports the brightest second instead of rating it).

---

## 1. Read-Only Inventory of `analyzer/page.jsx` & Child Components

### 1.1 Section Map of `frontend/src/app/analyzer/page.jsx` (2,368 lines)

| Lines | Section | Notes for Stage 1 Pure Split |
|---|---|---|
| 1–69 | Imports, constants, pure helpers (`QUALITY_RATING_BADGE`, `qualityMetricPill`, `startedByLabel`, `formatJobElapsed`) | Extract pure helpers to `analyzer/analyzerHelpers.js` |
| 71–140 | Component state, refs, static `platforms` & `stages` | Keep top-level orchestration state in `page.jsx` or custom hook `useAnalyzerJobs.js` |
| 142–462 | Polling (`pollJobStatus`), progress creep effect, `localStorage` recovery, history/active-jobs fetchers, AI finders toggle API | Extract job/polling/history hooks cleanly |
| 464–774 | `openSavedReport`, `exportReportPdf`, `startAnalysis` (XHR upload + duplicate check), cancel/watch/stop handlers | Keep handlers wired to extracted UI sections |
| 776–814 | Derived render state (`verdictView`, `forecastState`, `degradedCount`, `shownProgressPct`, etc.) | Keep derived state memoized/clear |
| 816–900 | Page header, Pre-Production Planner toggle, alerts (`role="alert"`), `<PageStatus />`, `noticeMessage` (`role="status" aria-live="polite"`), `<StartingNote />` | **Note:** `tests/liveRegions.test.mjs` statically checks `analyzer/page.jsx` for `role="alert"` and `role="status" ... aria-live="polite"` — keep these in `page.jsx` |
| 902–968 | AI Review Finders team toggle card + confirmation portal dialog | Extract to `AiFindersCard.jsx` |
| 970–1188 | "Running now" shared active jobs banner + Stop Job & Duplicate Job portal dialogs | Extract to `ActiveJobsBanner.jsx` + `AnalyzerDialogs.jsx` |
| 1190–1443 | Upload dropzone, platform/optional-check chips, Run/Stop controls, 8-stage progress rail | Extract to `UploadAndStagePanel.jsx` |
| 1445–1635 | Empty state + Saved Report History table + "Load older" pagination | Extract to `ReportHistoryTable.jsx` |
| 1637–1915 | Report Verdict Overview card, warning/info banners, Repeating Presenters card, AI Suggestions card | Extract to `ReportVerdictSection.jsx` |
| 1917–1934 | Platform Report tabs (`{p} Report`) | Extract to `ReportPlatformTabs.jsx` |
| 1936–2194 | Report Left Column: Quality Findings & Evidence (incl. CTA verdict), Technical Quality metrics, Camera & Transition Timeline, collapsed `<details>` Run Details audit table | Extract to `ReportFindingsSection.jsx` + `ReportTechnicalDetails.jsx` |
| 2196–2328 | Report Right Column: Performance Forecast card (locked/unlocked, p25–p75, Median p50, Confidence %, Repetition Risk, Calibration Factor, Diagnostics button, narrative, proposed window) | Extract to `ReportForecastCard.jsx` |
| 2330–2365 | Below-grid: `<WhatIfSimulator mode="video_linked" />`, `<PostLinkingPanel />`, `<DiagnosticBreakdownModal />` | Keep mounted at bottom of report view |

*Note on other components checked:* `ForecastBars.jsx` (Dashboard KPI forecast vs actual chart) and `GrowthTracker.jsx` (Dashboard/Competitors post growth widget) are **not** imported by `analyzer/page.jsx`, so they are out of scope for the Analyzer redesign.

### 1.2 Every Number, Score, Percentage, Badge & Label on the Analyzer Page

| UI Surface & File | Current Wording / Format | Frontend Route / Prop | Backend Source & True Mathematical Meaning |
|---|---|---|---|
| **Verdict header** (`page.jsx:1656-1666`) | `Overall Verdict: {label}` + duplicate pill `{label}` | `/api/analyze/[jobId]/report` -> `deriveVerdict(report)` | Precedence: `Needs fixes` (`mustFixCount > 0`) > `Incomplete review` (`unavailableCheckCount > 0`) > `Checks suggested` > `Passed`. Route synthesizes `"READY"` if verdict missing & `mustFixCount === 0`. |
| **Classification badge** (`page.jsx:1667-1677`) | `{CONTENTTYPE} ({confidence}%)` | `report.classification.{contentType, confidence}` | `backend/agents/classifier.py`: **LLM self-reported** `0..1` float from Gemini, multiplied by `100` & rounded in `report/route.js`. Falls back to `"product"` / `"skincare"`. NOT a calibrated probability. |
| **FIX / CHECK counts** (`page.jsx:1690-1706`) | `FIX {mustFixCount}` / `CHECK {recommendedCount}` | `report.{mustFixCount, recommendedCount}` | Exact count of `MUST_FIX` and `RECOMMENDED` findings (`STRATEGIC` is filtered out by `visibleIssues`). |
| **Audio Loudness** (`page.jsx:1707-1721`) | `LOUDNESS {lufs} LUFS` + `{peak} dBTP true peak` | `report.{audioLoudness, audioTruePeak}` | `backend/preprocessor/audio_loudness.py`: EBU R128 integrated loudness (`LUFS`) and true peak (`dBTP`) via ffmpeg `loudnorm`. |
| **CTA Verdict sub-row** (`page.jsx:1986-2005`) | `CTA verdict: {verdict}` · `sources disagree (...)` · `confidence: {confidence ?? "unknown"}` | `report.ctaVerdict` | `orchestrator.py:build_cta_verdict()`: Reconciles LLM `narrative_features` CTA with QC CTA findings. Returns a `0..1` float on agreement, the string `"low"` on conflict, or `null` when no sources. Mixed types, no unit. |
| **Technical Quality** (`page.jsx:2025-2083`) | `Technical quality` · `{W}x{H} · {fps} fps · measured in {s}s · ffprobe + OpenCV, no AI`; 7 metric rows with `value unit` + rating pill | `report.quality` | `backend/preprocessor/video_quality.py:measure_quality()`: 7 deterministic metrics over 10 1-second windows (`bitrate` in `bppf`, `compression` in `x`, `sharpness` fraction of video, `noise` in grey levels, `exposure` in `%`, `frame_rate` in `%` repeated pairs, `camera_shake` in `%` of frame width [unrated]). No 0–100 quality scores exist. |
| **Camera & Transition Timeline** (`page.jsx:2085-2136`) | `{timestamp}`, `{type}`, `{description}`, `{source} (+ gemini)`, `unconfirmed` | `report.videoEvents`, `report.videoEventsStatus` | OpenCV cut/motion detector + optional Gemini verification. `unconfirmed` = seen by Gemini only, not OpenCV. |
| **Run Details `<details>`** (`page.jsx:2139-2191`) | `started`, `finished`, `git {sha}`, stage, `model · provider`, `prompt {verdict}`, `{seconds}s`, `{status}` | `report.runAudit` | Pipeline execution metadata for debugging/ops. |
| **Forecast Hero Range** (`page.jsx:2251-2257`) | `ESTIMATED 7-DAY VIEWS (p25 - p75)` / `{p25} - {p75}` / `Median ~{p50} views` | `report.prediction.{p25, p50, p75}` | `backend/prediction/scorer.py`: Only `p25`, `p50`, `p75` exist (no p10/p40/p90). Pool = up to 100 recent posts (`views > 0`), min 10 real posts (`own` preferred over `competitor`). `adj_p50 = int(raw_p50 * (1 - novelty_penalty) * timing_score * calibration_factor)`. `half_range = ((raw_p75 - raw_p25) / 2) * presenter_spread_mult`. `adj_p25 = max(0, int(adj_p50 - half_range))`, `adj_p75 = max(adj_p50, int(adj_p50 + half_range))`. |
| **Forecast Confidence** (`page.jsx:2261-2264`) | `Confidence Score: {confidence}%` | `report.prediction.confidence` | `scorer.py:162-179`: **Heuristic step function**, NOT a probability. Starts `0.85`, `-0.15` if new presenter, `-0.10` if `HIGH` novelty risk. Because Face++ was removed, `is_new_presenter` is almost always `False`, so it outputs `85%` or `75%` regardless of sample size, tier, variance, or real accuracy. `report/route.js` also invents `85` if null. |
| **Repetition Risk** (`page.jsx:2266-2270`) | `Repetition Risk: {LOW \| MODERATE \| HIGH}` | `report.prediction.noveltyRisk` | `backend/intelligence/similarity.py`: Derived from `0–100` weighted similarity score over last 50 posts (`<40` HIGH, `<70` MODERATE, `>=70` LOW). UI defaults missing to green `LOW`. |
| **Calibration Factor** (`page.jsx:2272-2275`) | `Calibration Factor: {N.NNN}x` | `report.prediction.calibrationFactor` | `backend/prediction/calibration.py`: Discrete step (`1.12` if >35% underprediction, `0.88` if >35% overprediction, else `1.0`) from 3-tier cascade requiring `>=5` evaluated actuals. UI defaults missing to `1.000x`. |
| **Proposed Window** (`page.jsx:2308-2315`) | `Proposed window: {label} — {note}` | `proposedSlot(report.prediction)` | `backend/prediction/timing.py`: Best `(weekday, hour)` bucket with `>=5` posts, formatted in Sri Lanka time (UTC+05:30). |
| **What-If Simulator** (`WhatIfSimulator.jsx`) | `What-If Counterfactual Simulator`, `Median ~{p50}`, `p25:/p50:/p75:`, `CONFIDENCE %`, `RETRIEVAL TIER`, `timing ×{score}`, `Assumptions (not measured)` | `GET/POST /api/what-if` -> `whatIfEngine.js` | Platform & Format = empirical pool swaps (min 10 posts). Timing = real `(weekday, hour)` bucket (min 5 posts) with unbounded ratio `bucket_avg / baseline_avg`. Presenter & Hook = assumption-only cards (no measured elasticity). |
| **Post Linking & Checkpoints** (`PostLinkingPanel.jsx`) | `Predicted P50`, `Actual Views`, `Delta`, `Within Range` / `{errorPct}% Error` | `GET /api/prediction/checkpoints` | `backend/prediction/error_pct.py`: `|actual - p50| / p50 * 100` (1 decimal). Automated checkpoints support **TikTok, Instagram, Facebook and YouTube**; a link must point to one post (profile, page and channel links are refused). |
| **Accuracy Diagnostics Modal** (`DiagnosticBreakdownModal.jsx`) | `Global System MAPE`, `Evaluated Actual Samples`, `Active Calibration Tiers`, `{mape}% MAPE`, `Stored Calibration Cascade Table (prediction_calibration)` | `GET /api/prediction/calibration` | Computes `|actual - p50| / actual * 100` (disagrees with `error_pct.py`!) and returns **`0.0` when `sample_count === 0`** (renders `0% MAPE` in green!). |

---

## 2. Jargon, Accuracy, Confidence & Platform Audit

### 2.1 Jargon -> Plain-Language Replacement Table (Statistically Verified)

| Current UI Wording | Where | Why It Confuses / Misleads | Proposed Plain Replacement + Tooltip |
|---|---|---|---|
| `ESTIMATED 7-DAY VIEWS (p25 - p75)` | `page.jsx:2251` | Raw quantile notation; also after adjustment, `p25/p75` are symmetric `adj_p50 ± half_range`, not exact empirical 25th/75th percentiles. | **Expected 7-day views** (display `{low} – {high} views`) · Tooltip: *"Estimated typical range for 7-day views based on similar posts on this platform."* |
| `Median ~{p50} views` / `Predicted P50` | `page.jsx:2256`, `WhatIfSimulator.jsx`, `PostLinkingPanel.jsx:681` | "Median" & "P50" are jargon. Calling it "most likely" would be statistically false because social views are right-skewed. | **Midpoint estimate: ~{val} views** (and **Expected midpoint** in Post Linking) · Tooltip: *"The middle point of comparable posts — half do better, half do worse. More realistic than an average because viral outliers don't skew it."* |
| `p25: X`, `p50: Y`, `p75: Z` (under bar) | `WhatIfSimulator.jsx:705-707` | Raw quantile labels with no unit. | **Low: {X} views · Mid: {Y} views · High: {Z} views** |
| `Confidence Score: 85%` | `page.jsx:2262`, `WhatIfSimulator.jsx:479` | Fake precision; heuristic step function stuck at 85%/75% that ignores sample size, tier, and real accuracy. | **Estimate strength: Low / Medium / High** with 1-line plain reason (e.g., *"Medium — compared against 42 similar Skincare Product posts"*). See §2.3. |
| `{CONTENTTYPE} ({confidence}%)` | `page.jsx:1675` | LLM self-reported float shown as a percentage probability. | Plain pill: **`Product video · Skincare`** (no `%`). Show amber badge **`Check video type`** only when `needsManualReview` is true. |
| `CTA verdict: ... confidence: 0.9 / low / unknown` | `page.jsx:1986-2005` | Mixed float/string/unitless value and internal term "verdict". | **`Call to action: Found`** / **`Missing`** / **`Unclear — check manually`** (with plain note if checks disagreed; hide raw float). |
| `Repetition Risk: LOW / MODERATE / HIGH` | `page.jsx:2266` | Negative framing; `LOW` default hides missing data. | **Content freshness:** `Fresh` / `Some overlap with recent posts` / `Very similar to recent posts` (or `Not checked yet` if null). |
| `Calibration Factor: 1.000x` | `page.jsx:2272` | Jargon; `1.000x` looks like active calibration when it's actually the uncalibrated default. | Move to Technical Details (or show plain note): **`Past-result adjustment: None yet`** (when `1.0` or `<5` linked posts), or **`Adjusted +12% based on N past posts`** / **`Adjusted -12% based on N past posts`**. |
| `Global System MAPE` / `{X}% MAPE` / `Mean Absolute Percentage Error` | `DiagnosticBreakdownModal.jsx` | Statistical acronym; also displays `0% MAPE` in green when `count === 0`. | When `count >= 5`: **`Typically off by ~{X}% (based on {N} linked posts)`**. When `count < 5`: **`Not enough real results yet ({N} of 5 linked posts)`**. |
| `Active Calibration Tiers` / `3-tier cascade rules` / `Stored Calibration Cascade Table (prediction_calibration)` / `RETRIEVAL TIER` | `DiagnosticBreakdownModal.jsx`, `WhatIfSimulator.jsx:483` | Leaks internal SQL table name and retrieval architecture jargon. | **`How past results adjust estimates`** (in Technical Details) and **`Comparison group`** (`Same category & format` / `Same format` / `All posts on platform`). |
| `What-If Counterfactual Simulator` / `COUNTERFACTUAL ALTERNATIVE OUTCOMES` / `no measured elasticity` | `WhatIfSimulator.jsx` | Academic jargon. | **`Test Changes (What-If)`** / **`How changes could affect views`** / **`Rough guidelines (not measured from your posts)`**. |
| `LOUDNESS -14.2 LUFS / -1.1 dBTP true peak` | `page.jsx:1707-1721` | Broadcast engineering units unfamiliar to social editors. | **Audio level:** Plain label (`Good volume` / `Too quiet` / `Too loud` / `Not measured`) with `-14.2 LUFS · -1.1 dBTP` as small secondary detail. |
| `Delta: +1,200` | `PostLinkingPanel.jsx:699` | Math shorthand. | **Difference:** `+1,200 views` (or `1,200 above midpoint` / `1,200 below midpoint`). |

### 2.2 Misleading Numbers, Invented Fallbacks & Formula Discrepancies

| # | Bug / Misleading Behavior | Exact Location | Fix Required |
|---|---|---|---|
| 1 | **`0% MAPE` shown for 0 samples (in green!)** | `api/prediction/calibration/route.js:148,158`; `backend/prediction/calibration.py:49,344,358`; `DiagnosticBreakdownModal.jsx:281,303,324,404` | Return `mape: null` when `count === 0`. In UI, gate accuracy display on `count >= 5` (matching calibration cascade threshold); below that show `"Not enough real results yet (N of 5 linked posts)"`. |
| 2 | **Error % formula mismatch** | `api/prediction/calibration/route.js:99` divides by `actualViews`; `backend/prediction/error_pct.py:34` & `checkpoints/route.js` divide by `predictedP50` | Unify on one documented formula (recommended: standard MAPE `|actual - p50| / actual * 100` for calibration/accuracy summaries, OR match `error_pct.py` `|actual - p50| / p50 * 100` everywhere so checkpoint pills and summary match — see Open Question #1). |
| 3 | **Invented `confidence: 85` fallback** | `api/analyze/[jobId]/report/route.js:197-206` | Return `null` when missing; never invent `85`. |
| 4 | **Invented `noveltyScore: 85.0` & clobbering `0`** | `api/analyze/[jobId]/report/route.js:226,242` (`\|\| 85.0`) | Use `?? null` so exact duplicates (`0`) stay `0` and missing stays `null`. |
| 5 | **Invented `presenterCluster: "Cluster_01"`** | `api/analyze/[jobId]/report/route.js:243` | Return `null` when missing. |
| 6 | **`benchmarkOwn` / `benchmarkCompetitor` fall back to `p50` then `0`** | `api/analyze/[jobId]/report/route.js:216-221` | Return `null` when missing instead of silently substituting `p50` or `0`. |
| 7 | **UI `\|\| 0` renders `0 - 0` / `Median ~0 views` / `NaN`** | `page.jsx:2253-2256`; `WhatIfSimulator.jsx:466,586-595,681,705-707`; `PostLinkingPanel.jsx:600-602,725` | Guard with `Number.isFinite(...)`; show `"Not enough data yet"` when quantiles are null; guard `actualShares` against null crash. |
| 8 | **Missing `noveltyRisk` defaults to green `LOW`; missing `calibrationFactor` defaults to `1.000x`** | `page.jsx:2268,2274` | Show `"Not checked"` / `"None yet"` when null/uncalibrated. |
| 9 | **Missing `"views"` units & mixed `x` vs `×` symbols** | `page.jsx:2253,2274`; `WhatIfSimulator.jsx:466,586-595,681,705-707` | Always append `"views"` to every view count/range; standardize on `×` for multipliers and consistent `en-US` number formatting. |
| 10 | **Timing score formula mismatch** | `orchestrator.py:2256` bounds `[0.9, 1.1]`; `whatIfEngine.js:860` uses unbounded `bucket_avg / baseline_avg` | Document in Technical Details / align wording so timing cards show the real bucket sample size and explain it is a historical posting-time ratio. |

### 2.3 Honest Confidence Audit

1. **Forecast `confidence_score` (`scorer.py:162-179`):**
   - **What it actually is:** `0.85 - (0.15 if is_new_presenter) - (0.10 if novelty_risk == "HIGH")`. Not a probability; ignores pool size (`selectedPoolSize`), match tier (`ownMatchTier`/`competitorMatchTier`), variance, and past MAPE. Since Face++ was removed, it is almost always `85%`.
   - **Replacement:** Do **not** show a `%`. Compute a transparent **Estimate strength** tier from real metadata already returned by the API:
     - **High:** `selectedPoolSize >= 30` AND match tier is `product_category+content_type` (not `fallback_pool`) AND `noveltyRisk !== "HIGH"`.
     - **Medium:** `selectedPoolSize >= 15` AND match tier is `product_category+content_type` or `content_type` (not `fallback_pool`).
     - **Low:** `selectedPoolSize < 15`, OR match tier is `platform_only` / `fallback_pool`, OR `noveltyRisk === "HIGH"`.
     - Always show the 1-line reason right underneath: e.g. *"Based on 42 similar Skincare Product posts on TikTok"* or *"Small comparison group (12 platform-wide posts)"*.
2. **Classification `confidence` (`classifier.py`):**
   - **What it actually is:** Gemini self-reported `0..1` float.
   - **Replacement:** Drop the `%` from the badge. Show plain content type + category; display a clear amber prompt *"Check video type"* only when `needsManualReview` is true (`< 0.70` or missing).
3. **CTA `confidence` (`orchestrator.py:512-565`):**
   - **What it actually is:** Minimum of LLM self-reported confidence on agreement, or the literal string `"low"` on conflict.
   - **Replacement:** Drop the raw number. Show plain CTA status (`Found` / `Missing` / `Unclear`) + *"Our checks disagreed — please verify manually"* when `conflict === true`.
4. **Real Accuracy Claims (`DiagnosticBreakdownModal` & Forecast card):**
   - Only display *"Typically off by ~X% (based on N linked posts)"* when `N >= 5` real on-time linked checkpoint results exist (matching the existing calibration cascade threshold `>= 5` in `prediction_calibration`). Below 5, always show *"Not enough real results yet (N of 5 linked posts)"*.

### 2.4 Platform Tabs Audit (Parked Item)

- **Current bugs in `page.jsx:1917-1934`:**
  1. `activeTab` is **never read** in the report body — clicking between TikTok / Instagram / Facebook / YouTube tabs changes the button style and literally nothing else.
  2. Tabs iterate over the upload form's `selectedPlatforms` instead of the opened report's platforms, and capitalize raw IDs (`Tiktok Report`, `Youtube Report`).
- **Proposed design:**
  - Use proper platform labels (`TikTok`, `Instagram`, `Facebook`, `YouTube Shorts`) with `role="tablist"` / `role="tab"` / `aria-selected`.
  - **Supported platforms (`TikTok`, `Instagram`):** Show the platform's forecast, timing window, and post-linking/checkpoint tracking. When a report's forecast was computed for one primary platform, clearly label which platform the forecast covers and allow switching to inspect the other platform's status.
  - **Unsupported platforms (`Facebook`, `YouTube Shorts`):** Display a clear `"Not tracked yet"` badge on the tab and an honest empty state in the performance panel: *"Performance tracking & automated checkpoints aren't available for Facebook / YouTube Shorts yet. Your quality checks above still apply to this video."*

---

## 3. Proposed New Layout (Text Wireframes)

Design hierarchy: **1. Verdict & What to Fix** → **2. Expected Performance & Post Linking** → **3. Test Changes (What-If)** → **4. Technical Details (collapsed by default)**. Uses existing `:root` dark theme tokens (`--bg-primary`, `--bg-card`, `--must-fix`, `--recommended`, `--pass`, `--text-primary`, etc.) and zero new UI libraries.

### 3.1 Desktop Wireframe (~1280px)

```text
+---------------------------------------------------------------------------------+
| Video Analyzer                                   [Pre-Production Planner]       |
| Upload & Run Bar (collapsed compactly when viewing a report, expandable)        |
+---------------------------------------------------------------------------------+
| [Running now banner - only when team jobs active]                               |
+---------------------------------------------------------------------------------+
| REPORT HEADER — VERDICT CARD                                                    |
|  [ NEEDS FIXES ]   Product video · Skincare      (optional: Check video type)   |
|  "2 must-fix issues found before posting. Audio is at a good level."            |
|  +----------+  +----------+  +------------------+  +------------------------+   |
|  | Must Fix |  | Suggested|  | Audio Level      |  | [ Export PDF Report ]  |   |
|  |    2     |  |    3     |  | Good (-14.2 LUFS)|  |                        |   |
|  +----------+  +----------+  +------------------+  +------------------------+   |
|  [Incomplete review / AI finders off / Repeating presenter banners if any]      |
+---------------------------------------------------------------------------------+
| PLATFORM TABS: [ TikTok ]  [ Instagram ]  [ Facebook (Not tracked yet) ]        |
|                [ YouTube Shorts (Not tracked yet) ]                             |
+---------------------------------------------------+-----------------------------+
| LEFT (62%) — WHAT TO FIX BEFORE POSTING           | RIGHT (38%) — PERFORMANCE   |
|                                                   |                             |
| Must Fix (2)                                      | Expected 7-Day Views        |
| +-----------------------------------------------+ | (TikTok)                    |
| | [FIX] 0:02 - 0:05 · Visual                    | |                             |
| | Text cut off by TikTok UI overlay             | |  8,400 – 19,200 views       |
| | -> Move captions 12% higher into safe zone    | |  Midpoint estimate:         |
| +-----------------------------------------------+ |  ~13,800 views  (i)         |
|                                                   |                             |
| Suggested Checks (3)                              | Estimate strength: Medium   |
| +-----------------------------------------------+ | Based on 42 similar         |
| | [CHECK] Whole video · Call to action          | | Skincare Product posts.     |
| | Call to action: Missing                       | |                             |
| | -> Add a clear closing prompt in final 3s     | | Content freshness: Fresh    |
| +-----------------------------------------------+ | Best posting window:        |
|                                                   | Thu 19:00 (Sri Lanka time)  |
|                                                   |                             |
|                                                   | Tracked accuracy:           |
|                                                   | Not enough real results yet |
|                                                   | (2 of 5 linked posts)       |
|                                                   | [ See accuracy breakdown ]  |
+---------------------------------------------------+-----------------------------+
| TRACK REAL RESULTS (Post Linking & 24h / 72h / 7d / 30d Checkpoints)            |
| [Paste published TikTok URL]  [Publish date & time (required)]  [Link Post]     |
| (4-col checkpoint cards: Actual views | Expected midpoint | Difference)         |
+---------------------------------------------------------------------------------+
| TEST CHANGES — WHAT-IF PLANNER (collapsed or compact below)                     |
| Platform / Format / Category / Best posting time (real data)                    |
| > Rough guidelines — Presenter & Hook (collapsed, marked not measured)          |
+---------------------------------------------------------------------------------+
| > TECHNICAL DETAILS (collapsed <details> by default)                            |
|   - Video quality measurements (7 deterministic metrics + resolution/fps)       |
|   - Camera & transition timeline                                                |
|   - AI suggestions (unmeasured)                                                 |
|   - Past-result adjustment & run/model audit table                              |
+---------------------------------------------------------------------------------+
| SAVED REPORTS HISTORY TABLE                                                     |
+---------------------------------------------------------------------------------+
```

### 3.2 Mobile Wireframe (~375px)

```text
+---------------------------------------+
| Video Analyzer                        |
| [ Pre-Production Planner (full-w) ]   |
+---------------------------------------+
| [ Upload / Run Video (stacked) ]      |
+---------------------------------------+
| VERDICT CARD                          |
| [ NEEDS FIXES ]  Product · Skincare   |
| "2 must-fix issues before posting."   |
| +----------------+ +----------------+ |
| | Must Fix: 2    | | Suggested: 3   | |
| +----------------+ +----------------+ |
| | Audio: Good (-14.2 LUFS)          | |
| +-----------------------------------+ |
| [ Export PDF Report (full width) ]    |
+---------------------------------------+
| PLATFORMS (horizontal scroll pills)   |
| [TikTok] [Instagram] [FB · N/A] ...   |
+---------------------------------------+
| 1. WHAT TO FIX BEFORE POSTING         |
|  [FIX] 0:02 - 0:05                    |
|  Text cut off by overlay              |
|  -> Move captions higher              |
|  [CHECK] Call to action: Missing      |
+---------------------------------------+
| 2. EXPECTED 7-DAY VIEWS (TikTok)      |
|  8,400 – 19,200 views                 |
|  Midpoint estimate: ~13,800 views (i) |
|  Estimate strength: Medium            |
|  (42 similar Skincare Product posts)  |
|  Freshness: Fresh                     |
|  Best window: Thu 19:00 SL time       |
|  Accuracy: Not enough real results    |
|  [ See accuracy breakdown ]           |
+---------------------------------------+
| 3. TRACK REAL RESULTS (1-col form)    |
|  [ Published URL input ]              |
|  [ Publish date & time ]              |
|  [ Link Post (full width) ]           |
|  (2x2 or 1-col checkpoint cards)      |
+---------------------------------------+
| 4. TEST CHANGES (1-col stacked cards) |
+---------------------------------------+
| > 5. TECHNICAL DETAILS (collapsed)    |
+---------------------------------------+
| SAVED REPORTS (scroll container)      |
+---------------------------------------+
```

---

## 4. Stage 1 Pure Refactor Split Plan (Zero Visual / Behavioral Change)

`frontend/src/app/analyzer/page.jsx` is 2,368 lines. Stage 1 splits it into focused modules under `frontend/src/app/analyzer/components/` with **zero visual, copy, CSS, or behavioral changes** so every existing unit and Playwright test passes unchanged.

### Proposed File Split
1. `frontend/src/app/analyzer/analyzerHelpers.js` — pure constants/helpers (`QUALITY_RATING_BADGE`, `qualityMetricPill`, `REPORT_CARD_GAP`, `startedByLabel`, `formatJobElapsed`, `PLATFORMS`, `STAGES`).
2. `frontend/src/app/analyzer/components/AiFindersCard.jsx` — AI review finders switch card + confirmation portal dialog.
3. `frontend/src/app/analyzer/components/ActiveJobsBanner.jsx` — "Running now" shared jobs banner.
4. `frontend/src/app/analyzer/components/AnalyzerDialogs.jsx` — Stop Job and Duplicate Job portal confirmation dialogs.
5. `frontend/src/app/analyzer/components/UploadAndStagePanel.jsx` — Dropzone, platform/optional-check chips, Run/Stop buttons, progress bar + 8-stage rail.
6. `frontend/src/app/analyzer/components/ReportHistoryTable.jsx` — History card, 7-column table, "Load older" button.
7. `frontend/src/app/analyzer/components/ReportVerdictSection.jsx` — Verdict overview card, warning/info banners, repeating presenters card, AI suggestions card.
8. `frontend/src/app/analyzer/components/ReportFindingsSection.jsx` — Findings & Evidence card (with CTA verdict), Technical Quality card.
9. `frontend/src/app/analyzer/components/ReportTechnicalDetails.jsx` — Camera & Transition Timeline + collapsed `<details>` Run details audit table.
10. `frontend/src/app/analyzer/components/ReportForecastCard.jsx` — Right-column Performance Forecast card.
11. `frontend/src/app/analyzer/page.jsx` — Slim coordinator (~450–550 lines) owning state, polling/upload/history effects, and rendering the composed sections.

### Static-Source Test Guards to Preserve in Stage 1
- `tests/liveRegions.test.mjs` regex-checks `src/app/analyzer/page.jsx` directly for `role="alert"` and `role="status"` followed within 80 chars by `aria-live="polite"`. **Keep these alert/status containers in `page.jsx`.**
- `tests/postLinkingPanelState.test.mjs` regex-checks `src/app/analyzer/page.jsx` for `<PostLinkingPanel` with `key={...}` and `platform={...}`. **Keep `<PostLinkingPanel />` mounted directly in `page.jsx`.**
- `tests/honestReporting.test.mjs` regex-checks `src/app/analyzer/page.jsx` for `data-testid="video-events-not-analysed"`, `eventsStatus === "skipped"`, `"Not analysed"`, `row.provider`, `row.status === "skipped"`. **Either keep that block in `page.jsx` during Stage 1 or update `honestReporting.test.mjs` in Stage 1 only if approved — safest for zero-test-change Stage 1 is keeping those exact JSX lines in `page.jsx` until Stage 5 moves them alongside a test update.**

---

## 5. Staged PR Plan (Small, Independently Mergeable Stages)

| Stage | Goal | Files Created / Changed | Risks & Mitigations | Tests to Add / Run |
|---|---|---|---|---|
| **Stage 1** | Pure refactor split of `analyzer/page.jsx` (zero visual/behavior change) | Create `analyzerHelpers.js` + 9 components under `analyzer/components/`; slim `analyzer/page.jsx` | Breaking static regex tests (`liveRegions`, `honestReporting`, `postLinkingPanelState`) -> keep guarded markup in `page.jsx`. | All existing `npm run check` (1,532 tests) + existing Analyzer Playwright specs pass **unchanged**. |
| **Stage 2** | Accurate API readings & 0-sample MAPE fix (no invented fallbacks) | `api/analyze/[jobId]/report/route.js`, `api/prediction/calibration/route.js`, `lib/forecastStrength.js` (new pure helper for Low/Medium/High estimate strength + accuracy threshold gating) | Existing tests expecting `confidence: 85` or `overallMape: 0` -> update affected route tests explicitly and document. | New unit tests: `tests/forecastStrength.test.mjs`, `tests/calibrationZeroSample.test.mjs`; update `reportRoute.test.mjs`. |
| **Stage 3** | Plain-language Verdict, Findings, Audio, CTA & Platform Tabs | `ReportVerdictSection.jsx`, `ReportFindingsSection.jsx`, `analyzer/page.jsx` (platform tabs with `TikTok`/`Instagram` supported, `Facebook`/`YouTube Shorts` marked `"Not tracked yet"` + wired `activeTab`) | `verdictParity.test.mjs` & `honestReporting.test.mjs` invariants -> preserve `deriveVerdict` labels and keep unavailable-check notes intact. | Unit tests for platform tab state + plain CTA/audio labels; Playwright spec for platform tabs & verdict/findings. |
| **Stage 4** | Plain-language Forecast Card, Honest Confidence & Accuracy Diagnostics Modal | `ReportForecastCard.jsx`, `DiagnosticBreakdownModal.jsx`, `lib/forecastDisplay.js` | Removing `p25/p50/p75`/`MAPE`/`Confidence %` may break old Playwright selectors -> update selectors in `performance-forecast-v5.spec.mjs` & `dashboard-calibration-p31.spec.mjs`. | Unit tests asserting zero jargon terms (`p25`, `p50`, `p75`, `MAPE`, `quantile`, `percentile`, `median`, `calibration`) and `"Not enough real results yet"` when `<5` samples; Playwright spec. |
| **Stage 5** | Plain-language What-If & Post Linking + Collapsed Technical Details | `WhatIfSimulator.jsx`, `PostLinkingPanel.jsx`, `ReportTechnicalDetails.jsx`, `analyzer/page.jsx` | Null `actualShares` crash & `NaN` in What-If ranges -> add strict `Number.isFinite` guards. Moving Video Events/Quality into collapsed `<details>` -> update `honestReporting.test.mjs` file target if moved. | Unit tests for null-safe ranges, plain What-If & checkpoint labels; Playwright specs `what-if-v5.spec.mjs`, `part-c-report-p39.spec.mjs`. |
| **Stage 6** | Accessibility (`dialogA11y`) & Mobile Responsiveness Polish | `AnalyzerDialogs.jsx`, `AiFindersCard.jsx`, `DiagnosticBreakdownModal.jsx`, `PostLinkingPanel.jsx`, `WhatIfSimulator.jsx`, `globals.css` | Regressing desktop layout -> scope mobile breakpoints (`<=640px`, `<=900px`) cleanly in `globals.css`. | Unit tests for `dialogA11y` integration + `liveRegions.test.mjs`; Playwright mobile viewport (375×812) & keyboard/Escape dialog tests. |
| **Stage 7** | PDF Report plain-language alignment (deferred follow-up) | `frontend/src/app/api/analyze/[jobId]/report/pdf/route.js` and PDF template helpers | Keep `verdictParity.test.mjs` and `reportPdf.test.mjs` green. | Update `reportPdf.test.mjs` for plain-language PDF wording. |

---

## 6. Test Plan

- **Every stage gate:** `npm run check` (`eslint src`, `node --test`, `next build` with dummy Supabase env vars) must pass with **0 failures and 0 skips**.
- **New unit/render tests:**
  - `tests/forecastStrength.test.mjs`: verifies Low/Medium/High estimate strength tiers, exact plain reasons, and `<5` vs `>=5` real-result accuracy gating.
  - `tests/calibrationZeroSample.test.mjs`: verifies `/api/prediction/calibration` returns `mape: null` (never `0`) when `count === 0` or `totalSamples === 0`.
  - `tests/analyzerPlainLanguage.test.mjs`: asserts rendered Analyzer report components contain **none** of the banned jargon tokens (`p10`, `p25`, `p40`, `p50`, `p75`, `p90`, `percentile`, `median`, `MAPE`, `quantile`, `calibration`, `counterfactual`) in visible UI copy, and always show units (`views`, `posts`).
  - `tests/analyzerPlatformTabs.test.mjs`: verifies TikTok/Instagram supported vs Facebook/YouTube Shorts `"Not tracked yet"` behavior and `aria-selected`.
- **Playwright E2E (run headless + open Playwright UI mode via `playwright.claude.config.mjs` for each UI stage):**
  - Stage 1: `analyzer-layout-c2.spec.mjs`, `analyzer-ui-polish.spec.mjs`, `part-c-report-p39.spec.mjs` (unchanged).
  - Stage 3–5: `performance-forecast-v5.spec.mjs`, `what-if-v5.spec.mjs`, `report-polish-r7.spec.mjs`, `dashboard-calibration-p31.spec.mjs`.
  - Stage 6: `dialog.spec.mjs` + new mobile-width (375px) & keyboard-accessibility assertions (Escape closes all Analyzer modals, no horizontal overflow on 375px).

---

## 7. Open Questions for Approval

1. **Accuracy error % formula (`calibration/route.js` vs `error_pct.py`):** Currently `/api/prediction/calibration` divides by `actualViews` (standard MAPE), while `backend/prediction/error_pct.py` and checkpoint pills divide by `predictedP50`. Should Stage 2 unify `/api/prediction/calibration` to match `error_pct.py` (so checkpoint pills and overall accuracy match identically), or keep standard MAPE (`÷ actualViews`) and update `error_pct.py`? *(Recommended: unify on `error_pct.py`'s `|actual - p50| / p50` in `/api/prediction/calibration` for frontend-only consistency, or keep both documented if backend Python shouldn't change in this PR.)*
2. **Minimum real-result threshold for showing "Typically off by ~X%":** The existing calibration cascade threshold is **`>= 5` linked posts** (`prediction_calibration`), while forecast pool minimum is **`10` posts** (`forecast_limits.json`). Should we gate accuracy claims at **`>= 5` linked posts** (recommended, matches calibration gating) or **`>= 10` linked posts**?
3. **PDF Export (`api/analyze/[jobId]/report/pdf`):** Should we keep the PDF export out of scope for this redesign, or add a follow-up stage to align PDF wording with the new plain-language UI?
4. **Stage 1 static-test handling for `honestReporting.test.mjs`:** Keeping the Video Events `<details>` block inside `page.jsx` in Stage 1 ensures literally zero test edits in Stage 1, then moves cleanly in Stage 5. Confirm that's good with you.
