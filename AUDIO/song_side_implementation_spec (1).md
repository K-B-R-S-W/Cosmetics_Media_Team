# Cosmetics Video QC — Song / Music Intelligence Implementation Specification

## 1. Purpose

This document defines the final implementation scope for the **song/music side** of Cosmetics Video QC.

The goal is to reliably answer three separate questions:

1. **Where is music actually present in the video?**
2. **What song/recording is being used?**
3. **What similar, short, and potentially trending alternatives could the media team use?**

The system must keep these questions separate. A system can detect music without identifying it, and a track can be unidentified without meaning it is unlicensed.

---

## 2. Verified results before implementation

### 2.1 Music-position detection is already experimentally successful

A YAMNet-based full-audio scan was tested against representative videos and correctly handled:

- speech-only video
- speech with quiet background music
- speech with clearly audible commercial music
- music-only video
- music beginning halfway through the video
- music beginning near the end of the video
- speech-to-music transitions

The important result is that the system does **not** need to assume that music is at 0:00, the middle, or the final 10 seconds.

The current experiment instead scans the entire audio track and produces candidate music regions.

### 2.2 ACRCloud recognition is proven

The ACRCloud AVR project was created with:

- Audio Source: `recorded`
- Audio Engine: `Audio Fingerprinting`
- Bucket: `ACRCloud Music`
- Third-party ID integration: Spotify, Deezer, YouTube, ISRC, UPC, ISWC
- Include Works: enabled

The test successfully returned a real recording with title, artist information, ISRC/UPC and third-party metadata.

### 2.3 SongFinder is proven as a useful second provider

SongFinder File Recognition through RapidAPI has also been tested manually and successfully identified short/non-obvious music snippets that ACRCloud did not identify.

Therefore the production design will use **two recognition providers**, not a single provider.

---

## 3. Final V1 architecture

```text
Video
  ↓
Full-audio extraction
  ↓
Music-segment detector
  ↓
Candidate music regions
  ↓
Select best candidate audio sample(s)
  ↓
ACRCloud Identification API
  ↓
If no usable match
  ↓
SongFinder File Recognition API
  ↓
If still no usable match
  ↓
UNKNOWN
```

### Important rule

`UNKNOWN` means:

> Music-like audio was detected, but neither recognition provider produced a sufficiently usable identification.

It must **not** automatically become:

- unlicensed
- copyrighted
- unsafe
- a defect

Licensing/approval is a separate business rule and should only be applied when the project has a real approved/licensing registry.

---

## 4. Music-segment detection

### 4.1 Responsibility

The detector answers:

> "Which parts of the video are worth sending to a music-recognition provider?"

It does **not** answer:

> "What song is this?"

### 4.2 Current experiment approach

The proof-of-concept uses YAMNet to scan the entire audio waveform and combine music/speech evidence into overlapping windows.

The experiment currently uses approximately:

- YAMNet audio classification
- ~4-second analysis windows
- ~2-second window step
- merged nearby candidate windows

The exact thresholds are still experimental and must be calibrated against real Cosmetics.lk footage before production hard-coding.

### 4.3 Expected outputs

Example:

```json
{
  "music_segments": [
    {
      "start_sec": 18.0,
      "end_sec": 29.5,
      "music_score": 0.88,
      "speech_score": 0.08
    }
  ]
}
```

A video can have:

- zero music segments
- one music segment
- multiple music segments

### 4.4 No-music case

When no sufficiently strong music candidate exists:

```text
music_status = "no_music_detected"
```

No recognition provider should be called in this case.

### 4.5 Mixed speech + music

Speech overlapping the beginning/end of a music segment is expected.

The detector should favor finding a **useful music-bearing region**, not attempt perfect voice/music separation in V1.

A small transition overlap is acceptable as long as the selected candidate contains enough identifiable music.

---

## 5. Candidate audio selection

The detector may return multiple candidate regions. Sending all windows to external providers is wasteful.

### 5.1 Candidate ranking

Rank candidate segments using:

1. music confidence
2. amount of continuous music
3. low speech dominance
4. usable duration
5. position only as a tie-breaker, not as a required assumption

### 5.2 Candidate extraction

Extract a short audio sample from the best region.

Recommended initial target:

```text
8–12 seconds
```

The extracted sample can include a small amount of surrounding context to avoid cutting the song immediately at a transition.

### 5.3 Multiple candidate attempts

If the best candidate does not produce a recognition match, a limited number of additional candidate regions may be tried.

Do not scan every window through every provider.

A reasonable V1 policy is:

```text
best candidate → ACRCloud
no match → SongFinder
no match → next strong candidate, if available
otherwise → UNKNOWN
```

The exact maximum number of external recognition attempts should be configurable so API cost can be controlled.

---

## 6. Provider 1 — ACRCloud

### 6.1 Integration

Use the ACRCloud Identification API already proven by the Colab experiment.

Current project host:

```text
identify-ap-southeast-1.acrcloud.com
```

Credentials:

```text
ACR_ACCESS_KEY
ACR_SECRET_KEY
```

Never print credentials in logs or UI.

### 6.2 Request behavior

Use the existing HMAC-signed `/v1/identify` request pattern proven in `AudioTest.ipynb`.

Send the selected candidate audio sample rather than the entire video.

### 6.3 Useful response fields

Normalize at least:

- title
- artists
- album
- release date
- ISRC when available
- UPC when available
- ACR ID when available
- Spotify metadata when available
- Deezer metadata when available
- YouTube metadata when available
- work information when available

Keep the raw provider response for debugging/audit where practical.

---

## 7. Provider 2 — SongFinder

### 7.1 Purpose

SongFinder is the **fallback recognition provider**.

It should be attempted when ACRCloud returns no usable identification.

### 7.2 Why it exists

The experiments showed that ACRCloud can identify normal commercial recordings very well, but some short/non-obvious/background/trending snippets were not identified by ACRCloud while SongFinder successfully identified them.

The provider strategy is therefore intentionally additive:

```text
ACRCloud = primary
SongFinder = fallback
```

### 7.3 Configuration

Add a provider configuration section for the RapidAPI credentials and endpoint rather than hard-coding the service URL in pipeline logic.

Recommended environment variables:

```text
SONGFINDER_RAPIDAPI_KEY
SONGFINDER_RAPIDAPI_HOST
SONGFINDER_API_URL
```

The exact endpoint/value should be taken from the SongFinder RapidAPI subscription configuration used by Cosmetics.lk.

### 7.4 Output normalization

SongFinder results must be converted into the same internal structure as ACRCloud results.

The rest of the application should not care which provider identified the track.

---

## 8. Unified internal music result

Create one normalized model for music recognition.

Example:

```json
{
  "status": "identified",
  "provider": "acrcloud",
  "title": "FREAKED OUT",
  "artists": ["Fat Papi", "prodshushy"],
  "album": "FREAKED OUT",
  "isrc": "QT3EY2629583",
  "upc": "0882000341440",
  "provider_confidence": 1.0,
  "segment_start_sec": 31.5,
  "segment_end_sec": 41.5,
  "raw_provider_result": {},
  "fallback_used": false
}
```

For unknown music:

```json
{
  "status": "unknown",
  "provider": null,
  "title": null,
  "artists": [],
  "segment_start_sec": 18.0,
  "segment_end_sec": 30.0,
  "fallback_used": true,
  "reason": "No usable identification from configured providers"
}
```

---

## 9. Recognition decision rules

### Case A — no music

```text
no_music_detected
→ do not call ACRCloud
→ do not call SongFinder
```

### Case B — ACRCloud match

```text
music detected
→ ACRCloud match
→ use ACRCloud result
→ do not call SongFinder unless a retry policy explicitly requires it
```

### Case C — ACRCloud no match, SongFinder match

```text
music detected
→ ACRCloud no match
→ SongFinder match
→ use SongFinder result
```

### Case D — both providers fail

```text
music detected
→ ACRCloud no match
→ SongFinder no match
→ UNKNOWN
```

### Case E — provider error

Do not silently convert an API error into `UNKNOWN` without preserving the error reason.

Store separate states for:

```text
no_music_detected
identified
unknown
provider_error
```

This is important for debugging and provider-health monitoring.

---

## 10. Music QC findings

The current database schema restricts `findings.agent` to the existing agent categories, so adding music findings requires a deliberate schema/model update rather than simply inserting a new string.

Recommended new logical agent/category:

```text
music
```

Suggested finding types:

### Informational

```text
Music detected: <song> — <artist>
```

### Unknown

```text
Music detected but could not be identified.
```

This should normally be informational/evidence, not an automatic defect.

### Licensing warning

Only after an approved/licensing registry exists:

```text
Detected track is not present in the approved music registry.
```

Do not create this finding merely because the provider returned `UNKNOWN`.

---

## 11. Proposed implementation files

The current project already has audio-related code in:

```text
agents/audio.py
agents/sound.py
preprocessor/audio_loudness.py
config/api_keys.py
app.py
db/schema.sql
```

Do not overload `agents/audio.py` with provider HTTP logic.

Recommended new modules:

```text
music/
    __init__.py
    detector.py
    models.py
    orchestrator.py
    providers/
        __init__.py
        acrcloud.py
        songfinder.py
```

Recommended responsibilities:

### `music/detector.py`

- extract/prepare full audio
- run music-position detection
- return candidate segments
- contain detector configuration

### `music/models.py`

- normalized music segment model
- normalized provider result model
- music recognition status enums/constants

### `music/providers/acrcloud.py`

- ACRCloud signing
- request construction
- response parsing
- provider-specific error handling

### `music/providers/songfinder.py`

- RapidAPI request
- provider-specific parsing
- provider-specific error handling

### `music/orchestrator.py`

- candidate ranking
- provider ordering
- fallback logic
- retry limits
- final `identified / unknown / provider_error` state

### `app.py`

Only orchestration/integration should happen here. Keep provider-specific logic out of the main pipeline function.

---

## 12. Existing `agents/sound.py` vs new music recognition

The project already has `agents/sound.py`, which currently works as a TikTok strategic sound-trend lookup using `scraped_posts.sound_id` frequency.

That is **not the same thing** as audio recognition.

Keep the responsibilities separate:

```text
agents/sound.py
→ platform/trend intelligence from scraped TikTok data

music/
→ recognize audio actually present in the uploaded video
```

The future recommendation system may combine both.

---

## 13. V2 — Similar-track recommendations

This should be built **after V1 recognition is stable**.

The goal is:

> Given the identified song, recommend short alternatives that feel similar and are useful for social content.

Example:

```text
Detected:
QKThr — Aphex Twin

Recommendations:
1. Similar track A — best 12s section
2. Similar track B — best 10s section
3. Similar track C — best 15s section
```

### Recommendation signals

The recommendation engine can use:

- genre
- mood
- energy
- tempo/BPM where available
- instrumental/vocal characteristics
- acoustic/electronic characteristics
- other available audio features
- similarity to the detected recording

The recommendation engine should return **short usable sections**, not only full-track names.

Example output:

```json
{
  "track": "Example Alternative",
  "similarity_score": 0.91,
  "suggested_start_sec": 14.0,
  "suggested_end_sec": 26.0,
  "reason": "Similar atmospheric electronic character"
}
```

---

## 14. V2 — Trending sound recommendations

Similarity and trend are different signals.

### Similarity

> "This sounds/feels like the current track."

### Trend

> "This sound is currently performing well on the target platform."

The final recommendation score can combine both:

```text
recommendation_score =
    similarity
    + trend relevance
    + content/platform fit
    + approved/licensing suitability
```

The trend input can come from the project's existing platform scraping/trend data. The existing `agents/sound.py` already provides TikTok sound-frequency recommendations from scraped posts.

Do not assume that a scraped `sound_id` alone is enough to identify the recording. Keep scraped trend metadata and actual audio recognition as separate provenance.

---

## 15. V2 — Recommended output categories

The recommendation UI/report should eventually separate recommendations into:

### Similar

Tracks with a similar musical character.

### Trending

Tracks/sounds that are currently relevant on the target platform.

### Safe alternative

Tracks that are similar and also present in the project's approved/licensing source.

This is more useful than a generic "replace this song" message.

---

## 16. What V1 should NOT do

Do not implement these as part of the initial song-recognition build:

- lyric transcription for licensing decisions
- source separation for full lyric analysis
- automatic copyright/legal conclusions
- automatic royalty/license verification without a real registry
- AI-generated song recommendations with no underlying catalog/data
- sending every audio window to every provider
- requiring a song to exist in order to mark the video as valid

These remain separate/future capabilities.

---

## 17. Cost and rate-limit controls

External recognition APIs must be treated as paid/limited resources.

Track at least:

```text
video_id
provider
request_count
candidate_start_sec
candidate_end_sec
success/failure
latency
provider error code
identified/not identified
```

The system should avoid duplicate recognition attempts for the same video/candidate where analysis can be reused.

A future cost dashboard should include music-provider usage alongside the existing Gemini/Groq/provider observability work.

---

## 18. Error handling

Provider failures must not break the entire video QC pipeline.

Example:

```text
Gemini succeeds
Audio loudness succeeds
Music detector succeeds
ACRCloud fails
SongFinder succeeds
→ overall QC continues
```

If both providers fail:

```text
→ save UNKNOWN / provider_error evidence
→ continue the rest of QC
```

Use structured logging with provider name, video identifier, and sanitized error information.

Never log Access Keys, Secret Keys, RapidAPI keys, or full authentication headers.

---

## 19. Testing plan

### Unit tests

Test:

- music segment merging
- candidate ranking
- minimum/maximum candidate duration
- no-music path
- ACRCloud response normalization
- SongFinder response normalization
- fallback ordering
- provider error handling
- unknown handling
- duplicate request prevention

### Integration tests

Use mocked provider responses first.

Cases:

```text
1. No music
2. ACRCloud match
3. ACRCloud no-match → SongFinder match
4. Both no-match
5. ACRCloud error → SongFinder success
6. Both providers error
7. Multiple music regions
8. Music starts at end
9. Music starts after speech
```

### Real-media acceptance set

Maintain a small labeled set containing:

- full songs
- speech-only
- quiet background music
- commercial song under speech
- music beginning halfway
- music beginning at end
- transition from speech to song
- trending/short snippets
- difficult unidentified/background sounds

The acceptance set should be re-run when detector thresholds or provider selection logic changes.

---

## 20. Definition of Done — V1

V1 is complete when all of the following are true:

- [ ] Entire audio track is scanned rather than assuming a fixed song position.
- [ ] No-music videos avoid external music-recognition requests.
- [ ] Candidate music regions are returned with timestamps.
- [ ] Candidate regions can be ranked and sampled.
- [ ] ACRCloud is integrated as the primary provider.
- [ ] SongFinder is integrated as the fallback provider.
- [ ] Both providers normalize into one internal result model.
- [ ] Provider order is ACRCloud → SongFinder.
- [ ] Both-provider no-match produces `UNKNOWN` rather than an automatic copyright/licensing defect.
- [ ] Provider errors are distinguishable from genuine no-match results.
- [ ] Credentials are loaded from environment/secrets configuration.
- [ ] Provider-specific logic is isolated from `app.py`.
- [ ] Music findings/data can be persisted without violating the existing findings schema.
- [ ] Unit/integration tests cover the fallback paths.
- [ ] Real-media acceptance tests cover beginning/middle/end/speech-overlay cases.
- [ ] Recognition request counts and provider failures are logged.

---

## 21. Definition of Done — V2 recommendations

V2 is complete when:

- [ ] An identified track can produce similarity features.
- [ ] A catalog/search source exists for alternative tracks.
- [ ] Recommendations return similarity scores/reasons.
- [ ] Recommendations return short usable time ranges where available.
- [ ] Platform trend data can contribute a trend score.
- [ ] Similarity and trend ranking are separate signals.
- [ ] Approved/licensed sources can be used as an additional filter.
- [ ] The UI/report clearly separates Similar, Trending, and Safe Alternative recommendations.

---

## 22. Final intended music intelligence flow

```text
                        VIDEO
                          │
                          ▼
                 FULL AUDIO EXTRACTION
                          │
                          ▼
                 MUSIC-SEGMENT DETECTOR
                          │
             ┌────────────┴────────────┐
             │                         │
        NO MUSIC                 MUSIC CANDIDATE(S)
             │                         │
             ▼                         ▼
       NO_MUSIC_DETECTED       CANDIDATE RANKING
                                       │
                                       ▼
                              ACRCloud — PRIMARY
                                       │
                           ┌───────────┴───────────┐
                           │                       │
                        MATCH                  NO MATCH
                           │                       │
                           ▼                       ▼
                       IDENTIFIED           SONGFINDER
                                                   │
                                       ┌───────────┴───────────┐
                                       │                       │
                                    MATCH                  NO MATCH
                                       │                       │
                                       ▼                       ▼
                                   IDENTIFIED               UNKNOWN


Future V2 after identification:

IDENTIFIED SONG
      │
      ├──────────────► SIMILARITY ENGINE
      │                      │
      ├──────────────► TREND DATA
      │                      │
      └──────────────► APPROVED/SAFE CATALOG
                             │
                             ▼
                  TOP SHORT-TRACK RECOMMENDATIONS
                             │
                   ┌─────────┼─────────┐
                   ▼         ▼         ▼
                SIMILAR   TRENDING   SAFE
```

---

## 23. Implementation order

Build the song side in this order:

### Phase 1 — Detection

1. Move the validated YAMNet experiment into `music/detector.py`.
2. Calibrate thresholds against the real acceptance set.
3. Implement candidate merging/ranking.
4. Add no-music detection.

### Phase 2 — Recognition

5. Add the normalized music models.
6. Implement ACRCloud provider.
7. Implement SongFinder provider.
8. Implement fallback orchestration.
9. Add structured result/error states.
10. Persist music evidence/results.
11. Add unit/integration tests.

### Phase 3 — Pipeline integration

12. Call the music orchestrator from the main video-analysis flow.
13. Keep existing loudness/transcription QC separate.
14. Add music findings to reports/UI.
15. Add provider/request observability.

### Phase 4 — Recommendation intelligence

16. Build similarity features/search.
17. Add short-section recommendation support.
18. Connect trend data.
19. Add approved/safe catalog filtering.
20. Add Similar / Trending / Safe Alternative UI/report sections.

---

## 24. Final design decision

The final song-side design is:

```text
Music position detection
        ↓
ACRCloud
        ↓
SongFinder fallback
        ↓
UNKNOWN when neither can identify
        ↓
(optional V2)
Similar + Trending + Safe short-track recommendations
```

This design keeps **detection**, **recognition**, **licensing status**, and **recommendation** as separate responsibilities. That separation is required so that an unidentified or unusual TikTok sound does not automatically become a false licensing violation.
