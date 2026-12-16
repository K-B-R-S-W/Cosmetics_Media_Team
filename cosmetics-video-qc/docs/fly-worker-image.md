# Fly worker image and cutover

This document is a template plus a runbook. Writing it made no Fly API call,
no model call, no Apify call and no image build or push. The worker image is
defined by `backend/Dockerfile.worker`; the build context is `backend/` and the
ignore file is `backend/.dockerignore`.

Related contract: `docs/fly-on-demand.md` (Machines API wake path) and
`docs/on-demand-worker.md` (idle exit, schedule tick, wake flags).

Automated CI/CD for this image is in `docs/ci-cd.md`: GitHub Actions runs the
offline suites, builds `sha-<12-char-sha>` from `backend/` on the Fly remote
builder when a backend change merges to `main`, and updates the stopped worker
Machine with `--skip-start --yes` (no `fly deploy` release, no `--config`).
`cosmetics-video-qc/deploy.sh` is the legacy EC2/systemd deployment script; it
does not touch Fly and is not used by this pipeline.

## What the worker needs to run

The process is `python -m worker.runner` started from `backend/`
(`backend/worker/runner.py`), on Linux Python 3.11.

| Need | Detail |
| --- | --- |
| Python | 3.11 (`python:3.11-slim-bookworm`). `backend/requirements.lock` is the pinned set; `backend/requirements.txt` records direct dependencies. The lock says it was frozen on Windows Python 3.11.15 and should be re-frozen on Linux; the image installs it as-is. |
| ffmpeg / ffprobe | System packages. Used for audio extraction (`music/detector.py`), transcription audio, keyframes and OCR stills. `FFMPEG_PATH` / `FFPROBE_PATH` default to `ffmpeg` / `ffprobe`. |
| Native libs | `ffmpeg`, `libgl1`, `libglib2.0-0`, `libsm6`, `libxext6`, `libxrender1` for `opencv-python`; `libgomp1` for TensorFlow; `libsndfile1` for audio decoding; `ca-certificates` for TLS. |
| Database | Supabase over HTTPS using `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` (service role, server-side only). `SUPABASE_DB_URL` / `DATABASE_URL` are only needed by `python -m db.init_db --verify`. |
| Object storage | S3-compatible storage (Tigris by default) via `S3_*`. The worker downloads the source video, uploads report PDFs and frames, and deletes generated artifacts. |
| Local disk | `WORKER_DATA_DIR` (image: `/data`) for `downloads/` and `frames/`. The worker downloads a video, extracts frames/audio, and `worker/cleanup.py` deletes the downloaded video, generated audio and frame directories after the job. Reports and heartbeat/settings live in S3/Supabase. **No durable local state is required**; a stopped Fly Machine resets its root filesystem, and `/data` is scratch. |
| Network | Supabase, Gemini, S3/Tigris, Apify, YouTube, and optional ACRCloud/Adyntel/healthchecks endpoints. Nothing listens on a port, so the Machine has no services. |

## Models: what loads, when, and where it caches

| Model / sensor | Loaded at process start? | Where it comes from |
| --- | --- | --- |
| YAMNet (music detection) | **No.** Lazy on the first music-detection call in `backend/music/detector.py` (`_load_yamnet`). | `tensorflow_hub` `hub.load("https://tfhub.dev/google/yamnet/1")`. The image runs the same load at build time with `TFHUB_CACHE_DIR=/opt/tfhub_modules`, so the runtime reads the baked cache and makes no model download. |
| demucs `htdemucs` (voice vs music separation) | **No.** Lazy, and only when `AUDIO_VOICE_MUSIC_SEPARATION=on` (default `off`). `backend/preprocessor/voice_music.py`. | `adefossez/HTDemucs` from the Hugging Face Hub (about 170 MB), baked into the image under `HF_HOME=/opt/hf_cache` at build; `HF_HUB_OFFLINE=1` afterwards, so a running worker never downloads it. CPU-only `torch==2.10.0+cpu` and `demucs==4.1.0` come from `backend/requirements-voice.txt` (not from the lock, which `deploy.sh` also installs elsewhere). About 12 s of CPU per 27 s clip on 4 threads (measured on a dev machine, not on Fly); videos over `AUDIO_VOICE_MUSIC_MAX_SEC` (180) are skipped. When it is off or unavailable the report says "not measured". |
| OCR / on-screen text | No local model. | Gemini API (`preprocessor/ocr_facts.py`), image stills sent per frame. |
| Speech transcription | No local model. | Gemini API (`preprocessor/transcribe.py`); audio is sent inline or through the Files API. |
| Scene detection | No local model. | OpenCV / PySceneDetect. |
| Embeddings | No local model. | Gemini embedding API. |
| Song recognition | Optional external API. | ACRCloud / RapidAPI when configured; otherwise the existing fallback behaviour. |

No other local weights are downloaded by this worker. (The demucs weights above are downloaded once, at image build.)

### Does the missing `tensorflow_hub` locally force the image to install it?

Yes, for real music detection. The four known failing local music-detector
tests are a local environment gap (`tensorflow_hub` not importable), not a
product decision. The image installs `tensorflow-hub==0.16.1` and
`tensorflow-cpu==2.21.0` from `requirements.lock`. If the import or the YAMNet
cache is missing at runtime, the worker reports `detector_degraded`; it does not
claim “no music”. The image build deliberately fails if the YAMNet bake fails,
so a broken cache is caught before the first paid job.

## Secrets and environment (names only)

Never put secrets in `backend/fly.toml` or the `fly.worker.toml` template. Set them only with `fly secrets set`
on the Fly app; the values are injected into the Machine at start and are not
visible in this repository or in the image. There is no `ARG`/`ENV` for a
credential in `backend/Dockerfile.worker`, and `backend/tests/test_worker_image_safety.py`
enforces that.

Names to set (values come from the existing backend environment and are never
printed or committed):

```text
SUPABASE_URL
SUPABASE_SERVICE_ROLE_KEY
SUPABASE_DB_URL
DATABASE_URL

S3_ENDPOINT_URL
S3_ENDPOINT_URL_S3
S3_REGION
S3_ACCESS_KEY_ID
S3_SECRET_ACCESS_KEY
S3_BUCKET
S3_CORS_ORIGINS

GEMINI_API_KEY_VIDEO
GEMINI_MODEL
GEMINI_MODEL_VISION
GEMINI_MODEL_EVENTS
GEMINI_MODEL_JUDGE
GEMINI_MODEL_TRANSCRIBE
GEMINI_MODEL_NARRATIVE
GEMINI_MODEL_OCR
GEMINI_HTTP_TIMEOUT_MS
GEMINI_OCR_THINKING_LEVEL
GEMINI_EMBEDDING_MODEL
# Competitor ads verdict (Gemini, text only): the ads key is optional and
# falls back to GEMINI_API_KEY_VIDEO when blank.
GEMINI_API_KEY_ADS
GEMINI_MODEL_ADS
GEMINI_THINKING_LEVEL_ADS

ACRCLOUD_HOST
ACRCLOUD_ACCESS_KEY
ACRCLOUD_ACCESS_SECRET
RAPIDAPI_KEY

APIFY_API_TOKEN_INSTAGRAM_1
APIFY_API_TOKEN_INSTAGRAM_2
APIFY_API_TOKEN_TIKTOK_1
APIFY_API_TOKEN_TIKTOK_2
APIFY_API_TOKEN_YOUTUBE_1
APIFY_API_TOKEN_YOUTUBE_2
APIFY_API_TOKEN_FACEBOOK_1
APIFY_API_TOKEN_FACEBOOK_2
APIFY_API_TOKEN_FACEBOOK_PAGES_1
APIFY_API_TOKEN_FACEBOOK_PAGES_2
APIFY_API_TOKEN_META_ADS_1
APIFY_API_TOKEN_META_ADS_2
APIFY_API_TOKEN_TIKTOK_ADS_1
APIFY_API_TOKEN_TIKTOK_ADS_2
APIFY_API_TOKEN_GOOGLE_ADS_1
APIFY_API_TOKEN_GOOGLE_ADS_2
APIFY_API_TOKEN_GOOGLE_ADS
APIFY_API_TOKEN_RESERVE_1
APIFY_API_TOKEN_RESERVE_2
APIFY_API_TOKEN_RESERVE
APIFY_API_TOKEN_INSTAGRAM
APIFY_API_TOKEN_TIKTOK
APIFY_API_TOKEN_YOUTUBE
APIFY_API_TOKEN_FACEBOOK
APIFY_API_TOKEN_META_ADS
APIFY_API_TOKEN_TIKTOK_ADS
YOUTUBE_API_KEY
YOUTUBE_CHANNEL_ACTOR

ADYNTEL_API_KEY
ADYNTEL_EMAIL
ADYNTEL_ENABLED
ADYNTEL_MAX_CREDITS_PER_CHECK

DAILY_BUDGET_USD
CLASSIFIER_CONFIDENCE_THRESHOLD
AUDIO_VOICE_MUSIC_SEPARATION
AUDIO_VOICE_MUSIC_MAX_SEC
AUDIO_VOICE_MUSIC_THREADS
QC_AI_FINDINGS
SCENE_THRESHOLD
RULES_JSON_PATH
PERSON_MATCH_MIN

COMPETITOR_ACCOUNTS_INSTAGRAM
COMPETITOR_ACCOUNTS_TIKTOK
COMPETITOR_ACCOUNTS_FACEBOOK
COMPETITOR_POSTS_PER_ACCOUNT
COMPETITOR_PROFILE_COST_CAP_USD
COMPETITOR_PROFILE_CALL_EST_COST_USD
COMPETITOR_SCHEDULE_WEEKDAY
COMPETITOR_SCHEDULE_HOUR
COMPETITOR_SCHEDULER_RUN_ON_START
SCRAPER_SCHEDULE_HOUR
SCRAPER_JOBS
SCRAPER_DELAY_MIN_SEC
SCRAPER_DELAY_MAX_SEC
INSTAGRAM_USERNAME
INSTAGRAM_PASSWORD
INSTAGRAM_SESSION_FILE

GOOGLE_ADS_ENABLED
GOOGLE_ADS_BUDGET_USD
GOOGLE_ADS_MAX_ADS
TIKTOK_ADS_ENABLED
TIKTOK_ADS_IN_CHECK
TIKTOK_ADS_SWEEP_BUDGET_USD
TIKTOK_ADS_SEARCH_MAX_ITEMS
TIKTOK_ADS_WIDE_SWEEP
APIFY_HTTP_TIMEOUT_SEC
APIFY_MAX_RETRIES
APIFY_WAIT_TIMEOUT_SEC
APIFY_RUN_DEADLINE_SEC

WORKER_ENTRYPOINT
WORKER_POLL_INTERVAL_SEC
WORKER_JOB_HARD_TIMEOUT_SEC
WORKER_SCRAPER_HARD_TIMEOUT_SEC
WORKER_RECLAIM_AFTER_SEC
WORKER_RECLAIM_SAFETY_MARGIN_SEC
HEALTHCHECKS_PROCESS_URL
HEALTHCHECKS_PROGRESS_URL
HEALTHCHECK_PROCESS_URL
HEALTHCHECK_PROGRESS_URL

POST_REFRESH_MAX_ITEMS
POST_REFRESH_MAX_USD
POST_REFRESH_TIMEOUT_SEC
POST_REFRESH_ACTOR_INSTAGRAM
POST_REFRESH_ACTOR_FACEBOOK
POST_REFRESH_ACTOR_TIKTOK
```

`WORKER_IDLE_EXIT_SEC`, `TFHUB_CACHE_DIR`, `WORKER_DATA_DIR`, `FRAMES_DIR` and
the Python settings are non-secret and are already in `backend/fly.toml`.

Example shape (names only; substitute values from the existing backend `.env`):

```bash
fly secrets set --app <fly-app> \
  SUPABASE_URL=<value> \
  SUPABASE_SERVICE_ROLE_KEY=<value> \
  GEMINI_API_KEY_VIDEO=<value> \
  APIFY_API_TOKEN_INSTAGRAM_1=<value>
```

Do this while the worker Machine is stopped. Never echo a secret in a log,
shell history or CI output, and never add one to either config file.

## Build and push

The first remote build is the real test. A local TensorFlow image is heavy and
is deliberately **not** built in this task. `docker` on this Windows terminal is
shadowed by a stray `C:\Windows\System32\docker` launcher; use `docker.exe` if a
real Docker CLI is needed.

### Recommended: remote build (no local Docker daemon)

From `backend/`:

```bash
fly deploy --remote-only --build-only --push --image-label worker \
  --config fly.toml
```

`--remote-only` is the default and builds on a Fly builder; `--build-only`
stops before deploying; `--push` pushes the image; `--image-label worker` tags it
`registry.fly.io/cosmetics-media-worker:worker`. Verified against the current
[`fly deploy` reference](https://fly.io/docs/flyctl/deploy/) (global
`--remote-only`, `--build-only`, `--push`, `--image-label`). `[build] dockerfile`
and `[build] ignorefile` in `backend/fly.toml` are relative to the build directory;
the Fly configuration reference notes that `fly deploy <directory>` sets the
context root ([App configuration](https://fly.io/docs/reference/configuration/)).

The live app config is `backend/fly.toml` (`app = "cosmetics-media-worker"`,
`primary_region = "sin"`, `restart.policy = "never"`). The root
`fly.worker.toml` is a reusable template with `<fly-app>` / `<region>`
placeholders and `restart.policy = "no"`; it is not used by the command above.
Do not merge or silently edit either file without a separate deployment review.

### Manual build/push (optional, needs a real Docker CLI)

From the repository root:

```bash
fly auth docker
docker.exe build -f backend/Dockerfile.worker -t registry.fly.io/<fly-app>:worker backend
docker.exe push registry.fly.io/<fly-app>:worker
```

`fly auth docker` authenticates the Docker client to `registry.fly.io`. Do not
use `docker` (the stray launcher) on this terminal. No image was built or pushed
while writing this document.

### Syntax-only check

If a real Docker CLI is available, a syntax check is enough and does not build:

```bash
docker.exe build --check -f backend/Dockerfile.worker backend
```

If it is unavailable, nothing was built and the first `fly deploy --remote-only`
is the real build test.

## Create the Machine

After the image exists and the app exists:

```bash
fly machine run registry.fly.io/<fly-app>:worker \
  --app <fly-app> \
  --region <region> \
  --name media-worker \
  --restart no \
  --metadata fly_process_group=worker \
  --vm-size performance-2x \
  --vm-memory 4096 \
  --env WORKER_IDLE_EXIT_SEC=60
```

The start command comes from the image (`CMD ["python", "-m", "worker.runner"]` in `Dockerfile.worker`). Do not pass `--entrypoint`: Fly would append the image CMD to it and the worker exits with `unrecognized arguments: python -m worker.runner`.

`--metadata fly_process_group=worker` is required: `scripts/ci/deploy_worker.sh` finds the Machine by that label and exits with code 3 without it.

`--vm-size performance-2x --vm-memory 4096` is the owner's decision (2
performance CPUs, 4 GB), **decided, pending: applied by the owner after all
tests pass**. Nothing in this repository runs a Fly command.

`--restart no` is required because `fly machine run` otherwise defaults to
`always` ([machine run reference](https://fly.io/docs/flyctl/machine-run/)).
Do **not** pass `--rm`: it destroys the Machine on exit, and a destroyed Machine
cannot be started by the wake call. `auto_destroy` defaults to `false`
([Machines resource](https://fly.io/docs/machines/api/machines-resource/)); keep
it false. There is no `--auto-destroy` flag on `fly machine run`; verify the
created config instead.

Verify and leave it stopped:

```bash
fly machine status <machine-id> --app <fly-app>
fly machine stop <machine-id> --app <fly-app>
```

Expected: `state=stopped`, `restart.policy=no`, `auto_destroy=false`, no
services. The create command may boot the Machine once; stopping it is the
supported on-demand state.

## Update an existing Machine (never start it)

Record the current image first, then update while stopped. `--skip-start` is
required: without it `fly machine update` can start the Machine and spend trial
minutes. The flag is documented in the current
[`fly machine update` reference](https://docs.fly.io/flyctl/cmd/fly_machine_update)
under "Updates machine without starting it."

```bash
fly machine status <machine-id> --app cosmetics-media-worker
fly machine update <machine-id> \
  --app cosmetics-media-worker \
  --image registry.fly.io/cosmetics-media-worker:<short-sha> \
  --skip-start
fly machine status <machine-id> --app cosmetics-media-worker
```

Rollback uses the exact previous image reference recorded from the first status:

```bash
fly machine update <machine-id> \
  --app cosmetics-media-worker \
  --image <previous-image-reference> \
  --skip-start
```

Expected after either update: new image, `state=stopped`,
`restart.policy=no/never`, `auto_destroy=false`, no services.

The same procedure is automated in `docs/ci-cd.md` (`deploy-worker.yml` and
`scripts/ci/deploy_worker.sh`). The automation discovers the one `worker`
Machine, waits for it to be stopped, updates only the image and verifies those
five fields. It does not start the Machine and does not pass `--config` to
`machine update`.

`kill_signal` and `kill_timeout` are deliberate in `backend/fly.toml`:
`SIGTERM` is handled by `runner.py` (`_handle_shutdown` sets `running=false`,
then the loop stops the heartbeat and exits), and `60s` is long enough to leave
the current poll without waiting for a whole job. If Fly kills the process
sooner, startup recovery on the next start (`_recover_stale_jobs` for
`analysis_jobs`, `_reap_stale_scrapers` for `scraper_runs`) reclaims the row.
Fly treats `kill_timeout` as best effort and sends `SIGTERM` again after it
([App configuration](https://fly.io/docs/reference/configuration/)).

## Crash-loop guard (why repeated starts stop)

Before this change, a worker that died before claiming a queued row left the row
`queued`; every status poll after 30 s with no fresh heartbeat called Fly again.
The existing server-side limits were not enough:

- `analysis_jobs.attempts` is `0..3` and is incremented only by
  `begin_reclaim_processing_job` when a `running` row goes stale; a row that
  never leaves `queued` stays at 0, and the cap only applies to stale-running
  reclaims.
- `scraper_runs` has no attempt column. The startup reaper only closes a queued
  row with no owner after `max(2700, scraper_hard_timeout + 300)` seconds —
  about 65 minutes at the default 3600 s timeout — so many re-wakes can fit in
  that window.

The frontend now records up to three wake attempts per queued row in existing
`settings` rows (`__system_wake_attempt:<source>:<id>:<n>`, no migration). A new
attempt is allowed only after the previous one is at least 30 s old; a fresh
worker heartbeat skips the wake and spends no attempt. After three attempts the
helper returns `wake_limit_reached` and makes no further Fly call for that row.
`/api/health` sees the still-queued row with three attempts and shows the
existing `problem` state with the plain message
“The worker did not start after 3 attempts. Check the Fly machine, then re-queue
the work.” Attempt keys for rows that are no longer queued are ignored, so a
finished row does not keep the sidebar red.

## Web host variables (Vercel)

Set these in Vercel → Project → Settings → Environment Variables, for
Production (and Preview only if the preview deployment should wake the worker).
They are server-side only; never prefix them with `NEXT_PUBLIC_`:

```text
ON_DEMAND_WAKE=fly
FLY_API_TOKEN
FLY_APP_NAME
FLY_WORKER_MACHINE_ID
CRON_SECRET
```

`FLY_API_TOKEN` must be an app-scoped token, not an organisation token; create
it with `fly tokens create deploy -a <fly-app> --name vercel-worker-wake
--expiry 720h`. `CRON_SECRET` is the bearer value checked by
`/api/cron/competitor-scan`. Redeploy the Vercel project after changing env
values so the running deployment picks them up.

## VM size

The worker runs **2 performance CPUs with 4 GB** (`[[vm]]` in `backend/fly.toml`
and `fly.worker.toml`): `size = "performance-2x"`, `memory = "4gb"`, up from
`shared-cpu-2x` / 4 GB. **Decided, pending: applied by the owner after all
tests pass.** Neither this document nor any script deploys it; CD updates only
the Machine image and never the VM size.

Reason for the CPU change: TensorFlow CPU import alone is typically several
hundred MB; YAMNet, librosa/scipy audio arrays, OpenCV frame extraction and the
ffmpeg child process can peak together, and shared CPU credits throttle that
burst. The exact peak is **unknown on Fly** and was not measured here. 1 GB is
too tight, and 2 GB leaves little headroom for a 1080p frame burst plus a second
concurrent decode.

Cost note: performance CPUs cost more per hour than shared CPUs. Billing still
follows the on-demand start and idle exit — the Machine stops on its own after
`WORKER_IDLE_EXIT_SEC`, and a stopped Machine is not billed for CPU or memory.
No price figures are stated here; take the current per-hour rate from the Fly
dashboard for the chosen region.

Measure the first real run, then decide:

```bash
fly ssh console --app <fly-app> -C "cat /sys/fs/cgroup/memory.peak"
```

If that file is absent (cgroup v1), use
`cat /sys/fs/cgroup/memory/memory.max_usage_in_bytes`, or watch `fly logs` for
OOM kills. Add about 30% headroom to the observed peak before downsizing. Do not
downsize below 2 GB without a measured peak.

## Cutover steps

1. Stop the old systemd worker so two workers never claim jobs:
   `sudo systemctl stop cosmetics-analyzer-worker` and
   `sudo systemctl disable cosmetics-analyzer-worker`; confirm with
   `pgrep -af "worker.runner"` that nothing remains.
2. Build/push the image (remote build above), create the Machine, set the Fly
   secrets while it is stopped, and verify `state=stopped`,
   `restart.policy=no`, `auto_destroy=false`.
3. Set the five Vercel variables above and redeploy the web app.
4. Queue one clearly marked test job that needs no model call. The honest
   zero-cost row is an `analysis_jobs` row whose `video_id` has no `videos`
   row: the worker claims it, fails with “Video record not found”, and marks it
   failed. Watch the sidebar go Starting → Online → Standby and confirm the
   Machine stops after `WORKER_IDLE_EXIT_SEC=60`.
5. Keep the competitor schedule **disabled** (`competitor_schedule.enabled =
   false`). The daily Vercel cron may still run, but the tick enqueues nothing
   while the setting is disabled. Enable it only after a separate approval.
6. Run one real job (with approval), measure the cgroup peak, and only then
   adjust `[[vm]]` memory.
7. Clean up only the test rows/objects created in step 4.

Rollback: set `ON_DEMAND_WAKE=off` on Vercel, redeploy, then re-enable and start
the systemd unit. Never run the systemd worker and the Fly worker at the same
time.

## What is not done / unknown

- No Fly call, deploy, secret, token, image build or push was made while writing
  this document. Nothing was built locally.
- The first remote build is the real test of the lock on Linux (the lock was
  frozen on Windows) and of the YAMNet bake.
- Fly cold-start time, the first heartbeat interval and the real Fly API
  round-trip are not measured on Fly.
- Peak memory is an estimate, not a measurement. Use the cgroup peak above.
- `launchBackend` is still in the production path; this change does not remove
  it.
