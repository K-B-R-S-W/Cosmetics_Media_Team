# Gap Closure Questionnaire — v6 Planning
## Final / Implementation-Locked (Round 3)

**Status:** All 14 identified gaps are in scope. This revision folds the
full **song/music implementation spec** in as the final §5, verified
against real test evidence (YAMNet position detection + ACRCloud primary
+ SongFinder fallback, confirmed working by the team). It also fixes a
real documentation bug found in Round 2 (CI/CD was self-contradictorily
listed as both active and "deferred"). Sections 1, 3, 4, 6, 8, 10, unchanged
from Round 1; §2 and §7 unchanged from Round 2; §9, §11, §12 unchanged
from Round 2. Only §5 and the cross-cutting sequence/effort sections
change in this revision.

---

## 1. Platform-rules enforcement — unchanged (Round 1)

Hard reject on `max_duration_sec`; adaptive frame sampling with a
60-frame Gemini ceiling; `logo_required` and `missing_cta_severity`
become enforced, not declared-only.

---

## 2. Deterministic blur/sharpness detection — unchanged (Round 2)

Four-signal rule: sharpness score below calibrated threshold + no
overlapping detected effect + persistence across adjacent frames +
Gemini visual agreement. Calibrated against a 15–20 clip labeled set,
not a guessed number. No separate "FP-rate agent" needed.

---

## 3. Video effects/filter classification — unchanged (Round 2)

Folded into the existing Visual agent's Gemini call as a
`detected_effects` field, rather than a 9th separate API call. Judge
cross-references against blur findings by timestamp overlap.

---

## 4. Multi-language transcription & QC — unchanged (Round 1)

`whisper-large-v3` default, auto-detect + optional language hint,
mandatory 20-clip multilingual benchmark, English-UI + original-language
evidence, diarization as a second audio-analysis layer.

---

## 5. Background music / audio content intelligence — full spec adopted, verified

### What changed

Round 2 scoped this as identification-only via a generic fingerprinting
API (AudD/ACRCloud, undecided, unverified). The team has since built and
tested a complete, working proof of concept, documented in
`song_side_implementation_spec.md`, and confirmed both the position
detector and the two-provider recognition pipeline work correctly on
real Cosmetics.lk footage. **This full spec replaces the Round 2 version
of §5.**

### Verified before this build starts

- **Music-position detection (YAMNet-based) is proven.** Tested against
  speech-only, quiet background music, clearly audible commercial music,
  music-only, music starting mid-video, music starting near the end, and
  speech-to-music transitions. The system does **not** assume a fixed
  song position — it scans the full audio track and returns candidate
  regions with timestamps.
- **ACRCloud recognition is proven** as the primary identification
  provider (fingerprinting engine, third-party ID linking to Spotify/
  Deezer/YouTube/ISRC/UPC/ISWC).
- **SongFinder (via RapidAPI) is proven as a working fallback** —
  confirmed by the team to correctly identify short/non-obvious trending
  snippets that ACRCloud did not recognize.
- Both results are confirmed by the team as working correctly end to end.

### Three separate questions, kept separate

1. Where is music present in the video? (**detection**)
2. What recording is it? (**recognition**)
3. What similar/trending short alternatives could the media team use
   instead? (**recommendation — V2, later**)

A track can be undetected without meaning no music is present, and
unidentified without meaning it's unlicensed. The pipeline never
collapses these into one automatic conclusion.

### V1 architecture

```
Video → full-audio extraction → music-segment detector →
candidate music regions → best candidate audio sample(s) →
ACRCloud (primary) → no usable match → SongFinder (fallback) →
still no match → UNKNOWN
```

`UNKNOWN` means *"music-like audio was detected but neither provider
produced a usable identification."* It must never automatically become
`unlicensed`, `copyrighted`, `unsafe`, or a defect — licensing status is
a separate rule, applied only once a real approved/licensing registry
exists.

### Music-segment detection

- YAMNet audio classification, ~4-second analysis windows, ~2-second
  step, merged nearby candidates. Thresholds are still experimental and
  **must be calibrated against real Cosmetics.lk footage** before being
  hard-coded for production — this includes the specific `music_score`
  cutoff used to decide "no music, skip the paid provider calls."
- A video can have zero, one, or multiple music segments.
- `music_status = "no_music_detected"` skips provider calls entirely.
- Mixed speech + music at segment edges is expected and acceptable; the
  detector favors a *useful* music-bearing region over perfect voice/
  music separation.

### Candidate selection

Rank candidates by music confidence → continuous-music duration → low
speech dominance → usable duration → position only as a tie-breaker.
Extract an 8–12 second sample from the best region (with small
surrounding context to avoid cutting mid-transition). Policy: best
candidate → ACRCloud → no match → SongFinder → no match → next strong
candidate if available → otherwise `UNKNOWN`. Maximum recognition
attempts per video must be configurable to control API cost — do not
scan every window through every provider.

### Providers

**ACRCloud (primary):** HMAC-signed `/v1/identify` request pattern
already validated. Normalize at minimum: title, artists, album, release
date, ISRC, UPC, ACR ID, Spotify/Deezer/YouTube metadata, work info.
Keep the raw provider response for audit where practical.

**SongFinder (fallback, via RapidAPI):** attempted only when ACRCloud
returns no usable match. Configuration (API key, host, URL) lives in
environment/secrets config, not hard-coded in pipeline logic. Output is
normalized into the same internal result model as ACRCloud — the rest of
the app never needs to know which provider identified a track.

### Unified internal result model

One normalized model regardless of provider, with explicit states:
`no_music_detected`, `identified`, `unknown`, `provider_error` — a
provider error must never be silently collapsed into `unknown`; it needs
to stay distinguishable for provider-health monitoring.

### New finding category: `music`

- **Informational:** `Music detected: <song> — <artist>`
- **Unknown (informational, not a defect):** `Music detected but could
  not be identified.`
- **Licensing warning (only once an approved registry exists):**
  `Detected track is not present in the approved music registry.` This
  finding is never created merely because a provider returned
  `UNKNOWN`.

### Proposed module structure (new)

```
music/
    detector.py       — audio extraction, YAMNet scan, candidate segments
    models.py          — normalized segment/result models, status enums
    orchestrator.py     — ranking, provider ordering, fallback, retry limits
    providers/
        acrcloud.py     — signing, request, response parsing
        songfinder.py    — RapidAPI request/response parsing
```

Provider-specific HTTP logic stays out of `agents/audio.py` and out of
`app.py` — `app.py` only calls the orchestrator. Kept explicitly separate
from the existing `agents/sound.py`, which is TikTok trend/frequency
intelligence from scraped posts, not audio recognition of the uploaded
video itself — the two may combine in a future recommendation feature,
but are not the same responsibility today.

### Explicitly out of scope this round (V1)

- Lyric transcription or lyric-based licensing decisions.
- Source separation for full lyric/content analysis.
- Automatic copyright/legal conclusions.
- Automatic royalty/license verification without a real registry.
- AI-generated song recommendations with no underlying catalog.
- Sending every audio window to every provider.
- Requiring a song to exist for a video to be marked valid.

### V2 — recommendation intelligence (future, not scheduled this round)

Once V1 recognition is stable: similarity-based alternative-track
suggestions (genre/mood/tempo/instrumentation), trend relevance from the
existing `agents/sound.py` scrape data, and an approved/safe-catalog
filter — surfaced as three separate categories (**Similar / Trending /
Safe Alternative**) rather than one generic "replace this song" message.
Needs an actual royalty-free/licensed catalog to draw from before it can
be built, which doesn't exist yet.

### Cost and error handling

Track per attempt: video ID, provider, request count, candidate time
range, success/failure, latency, provider error code, identified/not.
Avoid duplicate recognition attempts for the same video/candidate where
prior analysis can be reused. Provider failures must not break the
overall QC run — if ACRCloud fails but SongFinder succeeds, QC continues
normally; if both fail, save `provider_error` evidence and continue the
rest of the pipeline. Never log access keys, secret keys, RapidAPI keys,
or full auth headers.

### Testing

Unit tests: segment merging, candidate ranking, min/max candidate
duration, no-music path, both providers' response normalization,
fallback ordering, provider error handling, unknown handling, duplicate-
request prevention. Integration tests (mocked providers): no music /
ACRCloud match / ACRCloud-no-match-then-SongFinder-match / both no-match
/ provider error paths / multiple music regions / music at start, middle,
end. A small **real-media acceptance set** (full songs, speech-only,
quiet background music, commercial song under speech, music at
beginning/middle/end, transition, trending/short snippets, difficult
background sounds) gets re-run whenever thresholds or provider logic
change — this is the same acceptance-set discipline used for §2 and §4.

### Acceptance criteria (Definition of Done — V1)

- Entire audio track is scanned; no fixed-position assumption.
- No-music videos generate zero external provider calls.
- Candidate regions are ranked, sampled, and capped to control cost.
- ACRCloud integrated as primary, SongFinder as fallback, both
  normalized into one result model.
- Both-provider no-match produces `UNKNOWN`, never an automatic
  licensing/copyright defect.
- Provider errors are distinguishable from genuine no-match.
- Credentials loaded from environment/secrets config, never hard-coded.
- Provider logic isolated in `music/providers/`, not in `app.py`.
- Music findings persist without breaking the existing findings schema.
- Unit/integration tests cover all fallback and error paths.
- Real-media acceptance set covers position edge cases.
- Request counts and provider failures are logged.

### One operational item, unrelated to the design

The proof-of-concept notebook used to validate ACRCloud contains live
API credentials in plaintext. This has no bearing on whether the design
is correct, but the keys should be rotated in the ACRCloud console before
this work is considered closed out, and production code should load
credentials from environment/secrets config only — which the module
design above already requires.

---

## 6. Automated test suite — unchanged (Round 1)

`pytest`, SQLite fixtures for integration tests, CI from the start,
regression tests for prior prediction/timing/judging bugs — plus the §5
music-pipeline test suite above, using the same framework and fixture
pattern.

---

## 7. Structured logging / error monitoring — unchanged (Round 2)

Sentry + Python `logging` for failures; analysis-history view backed by
the existing `reports` table; PDF export extended from the existing
`export/export_pdf.py` rather than rebuilt. Music-provider request/
failure logging (§5) uses this same structured-logging path.

---

## 8. Video deduplication — unchanged (Round 1)

Exact (SHA-256) and near-duplicate (perceptual fingerprint) detection;
exact duplicates offer report reuse with an explicit re-run override;
analysis version stored per report.

---

## 9. Historical data backfill / seeding — unchanged (Round 2)

No import pipeline. One-time seed scrape (10–20 posts/platform, own +
competitor accounts) using the existing Apify scraper. Provenance
simplified to `own_scrape` / `competitor_scrape` — no legacy tier needed.

---

## 10. Native platform API integration — unchanged (Round 1)

Additive owner-insights layer; YouTube Analytics first; Instagram behind
an adapter contract pending Meta app permissions; TikTok's Research API
excluded as a dependency — only an officially available owner-account
product is scheduled, and only after access is verified.

---

## 11. Database scaling: SQLite → Postgres — unchanged (Round 2)

Deferred. Running locally for now; no near-term hosting/multi-user
requirement. Revisit only on an actual future hosting change.

---

## 12. Authentication / access control — unchanged (Round 2)

Deferred. No login system for now, internal/local-only use. Standing
risk, not a task: this is only safe as long as the app is never
network-exposed. Revisit if hosting changes.

---

## 13. CI/CD — unchanged in substance, **placement corrected**

Round 2 listed this as active work in the effort table but filed it
under "Phase D — deferred" in the sequence, which contradicted itself.
**Corrected in this revision:** CI/CD is active, near-term work, not
gated on anything deferred (Postgres/auth). GitHub Actions; compile/
import check + `pytest` (now including the §5 music-pipeline suite) +
lint + migration/schema validation on every push; staging and production
environments; deployment gated on a green, protected main branch.

---

## 14. Cost / rate observability on Gemini & Groq — extended

Per-call usage accounting (provider, model, tokens, frames, cost
estimate), configurable pricing, per-video and rollup dashboards,
combined variable/fixed/forecast operating-cost ledger. **Now explicitly
includes music-provider (ACRCloud/SongFinder) usage and cost** alongside
Gemini/Groq, per §5's cost-tracking requirement — one dashboard, not two.

---

# Cross-cutting implementation rules (unchanged from Round 2)

**A. Version every analysis.** **B. Keep deterministic decisions
deterministic** — extends to §5's `identified` / `unknown` /
`provider_error` states, none of which are softened by an LLM's
discretion. **C. Separate technical defects from style/informational
metadata** — §5's `music` findings follow the same Defect / Warning /
Informational / Evidence taxonomy as everything else; `unknown` is
Informational, not Defect. **D. Preserve source provenance** —
`own_scrape` / `competitor_scrape`, with native-API data (§10) modeled
in its own table, not as a provenance tag.

---

# Planning pass: effort, ownership, rollout (updated)

| # | Workstream | Size | Rough effort | Change from Round 2 |
|---|---|---|---:|---|
| 1 | Platform rules / frame budget / CTA-logo wiring | M | 2–4 eng-days | unchanged |
| 2 | Deterministic sharpness + persistence + calibration set | M | 2–4 days | unchanged |
| 3 | Effects field on Visual agent + Judge cross-reference | S–M | 1–3 days | unchanged |
| 4 | Multilingual Whisper v3 + diarization + benchmark | L | 5–8 days | unchanged |
| 5 | Music detection (YAMNet) + ACRCloud + SongFinder + orchestration + tests | L | **7–10 days** | **larger than Round 2's ID-only estimate (3–5 days)** — full spec includes a position detector, two providers, fallback orchestration, a normalized result model, and a dedicated test suite, not just one API call |
| 6 | pytest + regression suite + CI checks | M | 2–4 days | unchanged |
| 7 | Logging/Sentry + history view + PDF export extension | S–M | 2–3 days | unchanged |
| 8 | Exact + near dedup + version-aware reuse | M | 2–4 days | unchanged |
| 9 | Initial seed scrape (10–20 posts/platform) | S | <1 day | unchanged |
| 10 | Native API adapter layer + provider integrations | XL | 10–20 days | unchanged |
| 11 | SQLite → Postgres migration | — | 0 (deferred) | unchanged |
| 12 | OIDC + RBAC + audit log | — | 0 (deferred) | unchanged |
| 13 | CI/CD staging + protected production path | M | 3–5 days | unchanged (placement fixed, not size) |
| 14 | LLM + music-provider + infra cost observability | M | 3–5 days | slightly wider scope, same estimate |

**Total rough engineering effort:** approximately **39–63
engineer-days** (up slightly from 35–56, entirely due to §5 growing from
an ID-only lookup to a full detection+recognition pipeline — which is
the right trade, since it's now built and verified rather than
speculative).

---

# Final implementation sequence (corrected — CI/CD placement fixed)

### Phase A — correctness and quality foundation
1. platform-rule enforcement
2. adaptive frame budgeting
3. deterministic sharpness scan + calibration set
4. effects field on Visual agent + Judge cross-reference
5. Whisper v3 switch
6. multilingual benchmark
7. automated tests
8. structured logging/error monitoring

### Phase B — data protection, data quality, and music intelligence (V1)
9. exact + near deduplication
10. initial seed scrape (own + competitor, 10–20 posts/platform)
11. music-segment detector (YAMNet) — move validated experiment into
    `music/detector.py`, calibrate thresholds against the acceptance set
12. ACRCloud provider integration
13. SongFinder fallback provider integration
14. music orchestration, normalized result model, persistence, tests
15. analysis/version provenance (own_scrape / competitor_scrape)
16. analysis history view + PDF export extension

### Phase C — native intelligence
17. native insight schema/adapters
18. YouTube Analytics integration
19. Instagram owner insights integration
20. TikTok owner integration, subject to an officially available product
21. prediction engine enrichment using native own-account signals
22. native-source fallback/coverage monitoring

### Phase D — infrastructure & operations (parallel-safe, not blocked by anything)
23. CI/CD (GitHub Actions, staging + protected production path)
24. cost/rate dashboard incl. music-provider usage, infra ledger, alerts

### Phase E — deferred (revisit only on a hosting/scale change)
25. Postgres migration
26. Authentication + roles + audit log

### Phase F — future / not scheduled
27. speaker diarization refinement
28. richer multilingual evidence handling
29. audio source separation + lyric-level content review (explicitly
    out of scope for §5 V1)
30. song recommendation intelligence — Similar / Trending / Safe
    Alternative (§5 V2, needs a royalty-free catalog first)
31. effect/music signals feeding trend and competitor intelligence

---

# Definition of Done (updated)

- all platform rules enforced in runtime, not merely declared;
- blur/sharpness uses the four-signal rule, passing the calibration set;
- effects reported as Visual-agent metadata, separate from defects, no
  added Gemini-call cost;
- Sinhala/English/Tamil and code-switched video supported via
  `whisper-large-v3`, verified against the 20-clip benchmark;
- **music position and identity are detected via YAMNet + ACRCloud +
  SongFinder fallback, with `UNKNOWN` never auto-becoming a licensing
  claim, and thresholds calibrated against real footage — verified
  working by the team**;
- automated regression tests cover prior prediction/timing/judging bugs
  plus the full §5 music-pipeline fallback and error paths;
- failures are structured, observable, alertable; analysis history is
  browsable and exportable to PDF;
- duplicate videos do not automatically consume the full paid pipeline
  twice;
- prediction pools are seeded via a one-time scrape;
- CI runs on every change, unblocked by deferred items;
- Gemini/Groq/**music-provider** usage and estimated cost are visible in
  one place;
- reports are reproducible from versioned models, prompts, rules, and
  data sources;
- Postgres and authentication remain explicitly deferred, with the
  network-exposure risk documented;
- **ACRCloud credentials rotated and moved out of the test notebook
  before this workstream is marked closed.**
