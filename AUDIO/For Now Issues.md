What is actually left to investigate/test?

Based on the v6 plan, I would split the remaining work into tests we should do before coding and features that are simply implementation tasks.

1. Blur / sharpness calibration — NEXT

This is the next real technical validation.

We need the 15–20 labeled clips containing:

sharp
real out-of-focus
shaky
intentional blur
motion blur / transitions

The media team labels them; engineering calibrates the OpenCV threshold. The proposed four-signal rule is:

low sharpness
+
no overlapping intentional effect
+
persists across adjacent frames
+
Gemini agrees
=
technical blur defect

The earlier review specifically concluded that no separate "FP-rate agent" is needed.

Status: not yet tested.

2. Effects classification

We need to test the proposed detected_effects output from the Visual agent.

Things to test:

motion blur
speed ramp
transition
zoom
camera movement
intentional blur
other stylized effects

The design is to add this to the existing Visual Gemini call, not create another Gemini API call.

Status: not yet tested.

This is closely related to #1, so I would actually test them together.

3. Platform rules

This is an implementation verification problem.

We need to prove:

YouTube selected
    ↓
YouTube rules actually apply


TikTok selected
    ↓
TikTok rules actually apply


Instagram selected
    ↓
Instagram rules actually apply

Including:

max duration
frame budget
CTA requirement
logo requirement
CTA severity

The v6 plan explicitly says these must be enforced at runtime rather than merely defined.

Status: implementation task; code audit/test still needed.

4. Whisper v3 / multilingual benchmark

We need to test the actual media audio against:

English
Sinhala
Tamil
Sinhala + English
Tamil + English

The planned target is whisper-large-v3, with auto-detection and language hints where needed.

The plan calls for a 20-clip multilingual benchmark.

Status: not yet validated.

5. Automated regression tests

This isn't something we need to research first; it is a build task.

The test suite needs to cover the existing bugs plus the new music pipeline. The v6 plan puts pytest and CI into the early correctness phase.

Status: implementation task.

6. Deduplication

Need to implement/test:

same exact video
↓
SHA-256 detects duplicate


slightly re-encoded / modified video
↓
perceptual duplicate detection


duplicate
↓
reuse previous report unless user explicitly reruns

The plan calls for exact + near-duplicate detection with version-aware reuse.

Status: implementation task.

7. Analysis history + PDF export

This is mostly an extension of things already present.

Earlier review confirmed that the reports table and PDF exporter already exist; the missing work is the history UI and broader export capability.

Need to implement/test:

video
 ↓
analysis
 ↓
history
 ↓
open old report
 ↓
PDF export

Status: implementation task.

8. Initial data seed

No historical backfill system is needed.

The agreed approach is simply:

existing Apify scraper
        ↓
10–20 recent posts per platform
        ↓
own + competitor data

That was deliberately reduced from the earlier backfill architecture.

Status: small implementation/operation task.

9. Native platform APIs

This remains a real external dependency.

The planned priority is:

YouTube
↓
Instagram
↓
TikTok

but only after actual access/credentials are verified.

Status: not cleared yet.

This is one of the remaining areas where we need to establish what Cosmetics.lk actually has access to before building.

10. Cost/rate observability

Need to build one place showing:

Gemini
Groq
ACRCloud
SongFinder

plus:

requests
errors
latency
estimated cost
per-video cost
monthly totals

The v6 plan explicitly expands the cost ledger to include the music providers as well as Gemini/Groq.

Status: implementation task.

11. Logging / Sentry / analysis monitoring

Need to make sure failures are observable without treating every minor scraper issue as a system failure.

Also:

analysis history
provider errors
pipeline failures

should use the same structured logging path. The earlier plan already identified structured Python logging + Sentry-style monitoring.

Status: implementation task.

12. Native prediction enrichment

This depends on #9.

Once native owner data is available:

scraped data
+
native owner data
↓
prediction enrichment

This is a later implementation phase, not something we need to investigate immediately.

What is NOT something we need to test now

These are intentionally deferred:

Postgres
Authentication / RBAC
Audit log

because you're running the system locally/internal first. The v6 plan explicitly defers them until hosting/scale actually requires them.

Also future:

audio source separation
lyric-level analysis
rich song recommendation intelligence

The Similar / Trending / Safe Alternative music recommendation feature we discussed is V2 and requires a real approved/licensed catalog first.

So the practical order from TODAY

We have:

✅ Music detection
✅ ACRCloud
✅ SongFinder fallback
✅ Music positioning

Next:

1. 🔴 Blur/sharpness calibration
2. 🔴 Effects classification
3. 🟠 Whisper v3 + multilingual benchmark
4. 🟠 Platform-rule enforcement
5. 🟠 Automated regression tests + CI
6. 🟠 Deduplication
7. 🟠 History + PDF
8. 🟡 Seed scrape
9. 🟡 Native API access verification
10. 🟡 Cost/rate observability
11. 🟡 Logging/Sentry
12. 🟢 Native prediction enrichment

And the next thing we should actually test is #1 + #2 together: blur/sharpness + effects.

That follows the earlier plan's sequencing and removes the biggest remaining quality-risk area before we start locking the final implementation work.