# CI/CD

This document covers the GitHub Actions pipeline for the whole repository and
the Fly worker CD. The Next.js frontend still deploys through the existing
Vercel GitHub integration; nothing here touches Vercel.

No live Fly, Apify, Gemini or Supabase call was made while writing or testing
this pipeline. The deploy script is exercised with a fake `flyctl` stub.

## What runs when

| Workflow | Trigger | What it does |
| --- | --- | --- |
| `ci.yml` | every pushed branch (PR branches in this repository included) and `workflow_call` from the deploy workflow | backend ruff + pytest, frontend lint + unit tests + `next build`, deploy-script tests, actionlint, and a P-IMG Playwright spec when `frontend/**` changed |
| `deploy-worker.yml` | push to `main` touching `cosmetics-video-qc/backend/**`, `cosmetics-video-qc/fly.worker.toml`, `.github/workflows/deploy-worker.yml`, or `cosmetics-video-qc/scripts/ci/**`; manual `workflow_dispatch` | calls `ci.yml` for the same commit, then builds and updates the one stopped worker Machine |

Job timeouts: `changes`/`actionlint` 10 min, `backend` 30, `frontend`,
`deploy-script` and Playwright 20 each, and `deploy` 60 (the deploy script can
wait up to 25 min for an idle worker plus build time). The reusable `ci` job in
`deploy-worker.yml` relies on the called workflow's per-job timeouts.

The workflows live at the git root, not inside `cosmetics-video-qc/`:

```text
<git root>/.github/workflows/ci.yml
<git root>/.github/workflows/deploy-worker.yml
```

Every path in the workflows therefore carries the `cosmetics-video-qc/` prefix.
The repo has a `.gitattributes` with `* text=auto eol=lf`; keep LF line endings
in the workflows and the shell script.

### Why a reusable workflow, not `workflow_run`

`deploy-worker.yml` calls `./.github/workflows/ci.yml` as a reusable workflow.
This guarantees the deploy job sees the **same commit and ref** that CI tested,
with no polling, no API race and no need to re-implement path filters.
`workflow_run` would run for every successful CI run on `main` and would have to
recompute the changed paths (its trigger does not support `paths`), so it is
not used. The cost is that a push to `main` runs the CI jobs twice: once for the
standalone `ci.yml` run and once inside `deploy-worker.yml`. That duplication is
deliberate and bounded to `main`.

### Pull requests

`ci.yml` no longer uses a `pull_request` trigger. A PR whose branch is in this
repository is covered by the `push` run for that branch, so it is not checked
twice. A PR from a fork is not checked by this workflow (this repository is
private; no fork workflow is expected). A push to `main` still runs CI once
standalone and once inside the deploy gate on purpose.

### Migration notice

If the diff adds or modifies `cosmetics-video-qc/backend/db/migration_*.sql`,
the `changes` job writes a warning to the job summary listing the files. It is
informational only. CI and CD **never** apply migrations.

### What CI deliberately does not run

- No Fly, Apify, Gemini, Supabase or paid API calls. The tests use dummy values
  and, for pytest, a dead local proxy (`http://127.0.0.1:9`) so an accidental
  external call fails fast.
- No paid backfills (`backfill_post_media`, preview re-cache) and no bucket
  lifecycle changes.
- No `worker/deploy_gate.py`; it needs database credentials and is a manual
  operational tool.
- No migrations.
- The full Playwright suite is not gated in CI. The job runs the offline
  `p-img-image-fallbacks.spec.mjs` (6 tests in the current file) with the fake
  Supabase identity provider and mocked APIs. The remaining `e2e/*.spec.mjs`
  files are also mocked/offline but are skipped in CI to keep the job bounded;
  run them locally with `npm run e2e`.

  <details>
  <summary>Playwright specs skipped in CI (all offline/mocked)</summary>

  `ads-rail-p7.spec.mjs`, `ads-status-p11.spec.mjs`, `ads-visibility-p9.spec.mjs`,
  `analyzer-ai-finders-p38.spec.mjs`, `analyzer-layout-c2.spec.mjs`,
  `analyzer-progress-g6.spec.mjs`, `analyzer-progress-p38.spec.mjs`,
  `banners-p9.spec.mjs`, `competitor-page-size-c1.spec.mjs`, `competitors.spec.mjs`,
  `competitor-schedule-v5.spec.mjs`, `competitors-loading-p24.spec.mjs`,
  `dashboard-calibration-p31.spec.mjs`, `dashboard-error-r4.spec.mjs`,
  `dashboard-p13.spec.mjs`, `dialog.spec.mjs`, `encoding.spec.mjs`,
  `engagement-p9.spec.mjs`, `forecast-tooltip-p20.spec.mjs`, `google-ads-p8.spec.mjs`,
  `growth-rebaseline-p15.spec.mjs`, `leaderboard-expanded-p31.spec.mjs`,
  `leaderboard-p15.spec.mjs`, `leaderboard-p16.spec.mjs`,
  `leaderboard-platform-filter-p40.spec.mjs`, `leaderboard-units-r2-11.spec.mjs`,
  `login-navigation-g7d.spec.mjs`, `media.spec.mjs`, `on-demand-status-p39.spec.mjs`,
  `on-demand-worker-p39.spec.mjs`, `organic-feed-p6.spec.mjs`,
  `organic-footer-p12.spec.mjs`, `organic-media-p7.spec.mjs`,
  `organic-order-p19.spec.mjs`, `organic-tiktok.spec.mjs`, `own-brands-p20.spec.mjs`,
  `p23-screens.spec.mjs`, `p24-screens.spec.mjs`, `p25-ui.spec.mjs`, `p26-ui.spec.mjs`,
  `p27-ui.spec.mjs`, `p29-details.spec.mjs`, `part-c-report-p39.spec.mjs`,
  `performance-forecast-v5.spec.mjs`, `picker.spec.mjs`, `post-growth-scale-v4.spec.mjs`,
  `profiles-refresh-v5.spec.mjs`, `reel-thumbnails-p9.spec.mjs`,
  `scoped-counts-p31c.spec.mjs`, `settings-error-r2-4.spec.mjs`, `settings-p19.spec.mjs`,
  `settings-website.spec.mjs`, `smoke.spec.mjs`, `social-kpi-columns-v4.spec.mjs`,
  `social-kpi-compare-p20.spec.mjs`, `social-kpi-p14.spec.mjs`,
  `social-kpi-p17.spec.mjs`, `stop-scan-p39.spec.mjs`, `system-status-c3.spec.mjs`,
  `system-status-unlock-g7c.spec.mjs`, `tiktok-ad-details.spec.mjs`,
  `tiktok-ads.spec.mjs`, `tracked-competitors-p24.spec.mjs`, `what-if-v5.spec.mjs`.

  </details>

## Running the e2e suite locally

The suite is offline: `e2e/support/fakeSupabase.mjs` is the identity provider and every
API route a spec needs is mocked. Storage is the one thing that can escape, so the recipe
pins it shut.

```bash
cd cosmetics-video-qc/frontend
npm run e2e                                        # every spec
npm run e2e -- on-demand-worker-p39.spec.mjs --headed
```

`npm run e2e` (`scripts/e2e.mjs`) runs Playwright with this environment:

| Variable | Value | Why |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_URL` | `https://e2e-dummy.supabase.co` | never a real project |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | `e2e-dummy-*` | never a real key |
| `ON_DEMAND_WAKE` | `local` | the UI is exercised with the on-demand worker on |
| every `S3_*` | present but empty | storage is unconfigured |

The storage pin works two ways:

- `assertNoLiveStorage()` aborts the run when the shell exports a real `S3_BUCKET`.
  Dummy names are allowed: `ci-dummy`, `e2e-dummy`, `dummy`, `dummy-bucket`, `test`,
  `test-bucket`, `example`, and the empty string.
- The child environment carries each `S3_*` name as an **empty string** instead of
  deleting it. `@next/env` — what `next dev` uses — only sets a name that is not already
  present, so this stops `frontend/.env.local` from supplying the live bucket. Without it
  a spec that PUTs through `/api/analyze/upload-url` uploads to the real bucket instead of
  failing. `tests/e2eEnv.test.mjs` proves both halves against the installed `@next/env`.

`playwright.config.mjs` applies the same guard and the same blank values to the dev
server, so a direct `npx playwright test` cannot reach live storage either.

A spec that needs the upload path must mock it the way `e2e/support/sharedBackend.mjs`
does (`/api/analyze/upload-url` plus `**/e2e-upload/**`) — never by pointing at a bucket.

## Fly config drift (found, not edited)

- `backend/fly.toml` is the live app config used by CD: app
  `cosmetics-media-worker`, region `sin`, `restart.policy = "never"`, process
  group `worker`, no services, no auto-destroy.
- `fly.worker.toml` at the project root is the creation template: app/region
  placeholders and `restart.policy = "no"`. It is not used by CD.
- The live `backend/fly.toml` header still says "template; this repository
  never calls Fly itself". That comment predates this CD and was deliberately
  left untouched; the deploy workflow now calls Fly.
- Both files agree on `[processes] worker`, the VM size, the environment and the
  absence of services. The only semantic difference is `never` vs `no`; both
  mean no restart, and CD verifies the live Machine accepts either.

## One-time setup checklist

These steps are for the repository owner and are **not** performed by this
change.

1. Create an app-scoped deploy token for the worker app:

   ```bash
   fly tokens create deploy -a cosmetics-media-worker --name github-ci --expiry 8760h
   ```

   Store the value as the GitHub secret `FLY_API_TOKEN` (repository-level, or
   preferably as a `production` environment secret after step 2). This token is
   separate from the Vercel wake token. Do not use an organisation token.

2. In GitHub: **Settings -> Environments -> New environment**, name it
   `production`. Optionally add required reviewers. The deploy job declares
   `environment: production`, so environment secrets and protection rules work.
   Restrict the production environment to the main branch (**Settings ->
   Environments -> production -> Deployment branches and tags -> Selected
   branches -> main**). Note that a `workflow_dispatch` only appears in the
   Actions UI once the workflow file is on the default branch, so this
   restriction does not block the first dry run.

3. In GitHub: **Settings -> Actions -> General**:
   - allow GitHub Actions workflows;
   - set the default `GITHUB_TOKEN` permissions to **read-only** (the workflows
     also declare `permissions: contents: read`).

4. Confirm the token can read and update machines for this app. On a machine
   where `flyctl` is already installed, read the token without echoing it and
   keep it in the environment (never in a command line or a log):

   ```bash
   read -rsp "Fly deploy token: " FLY_API_TOKEN; printf '\n'; export FLY_API_TOKEN
   flyctl machine list --app cosmetics-media-worker --json
   unset FLY_API_TOKEN
   ```

   If that returns 401/403, the token is not scoped to this app or lacks
   Machines access. Create a new **app-scoped deploy token** for
   `cosmetics-media-worker`; do not request an organisation token. The first
   real (non-dry-run) workflow run will also prove write access with the
   `machine update` call.

5. Optional repository variable `FLY_APP`. The workflow defaults to
   `cosmetics-media-worker` when it is absent. It must match `app` in
   `backend/fly.toml`; the deploy build reads that file.

## Deploy flow

```text
push to main (backend/fly/ci paths)
          |
          v
deploy-worker.yml
  concurrency: deploy-worker (queue, never overlap)
          |
          v
  ci job (reusable ci.yml, same commit)
          |
          | CI failed -> stop, no Fly call
          v
  deploy job (environment: production, optional reviewers)
          |
          v
scripts/ci/deploy_worker.sh
  1. build from backend/ on the Fly remote builder
     flyctl deploy --remote-only --build-only --push \
       --image-label sha-<12> --build-arg GIT_SHA=<sha> \
       --config fly.toml
  2. flyctl machine list --json
     select exactly one machine whose process group is "worker"
  3. wait for that machine to be stopped (poll every 20 s, max 25 min)
  4. flyctl machine update <id> --app ... --image <new-ref> --skip-start --yes
     (no --config; only the image changes)
  5. flyctl machine list --json and verify:
       image == new ref, state == stopped, restart == no/never,
       auto_destroy == false, services == []
  6. move the legacy `worker` label to the new image, best effort, AFTER the
     verified update:
       flyctl auth docker
       docker buildx imagetools create \
         --prefer-index=false \
         -t registry.fly.io/cosmetics-media-worker:worker \
         registry.fly.io/cosmetics-media-worker:sha-<12>
     Failure here is a WARNING, not a deploy failure; the sha tag is the source
     of truth. The step is skipped for an image_tag rollback.
  7. job summary: new image, previous image, machine id, final state,
     worker-label status, rollback command
```

The pipeline never starts the Machine and never calls the Vercel wake endpoint.
`--skip-start` and `--yes` are required; see the flag notes below.

### Waiting for an idle worker

The worker is deliberately stopped when idle. A deploy must never interrupt a
running job:

- `stopped` -> update the image immediately.
- `started`, `starting`, `stopping` -> poll `machine list --json` every
  `DEPLOY_POLL_SEC` (default 20 s), up to `DEPLOY_WAIT_MIN` (default 25 min).
  If it reaches `stopped`, update. On timeout, fail; the script never
  force-stops the Machine.
- any other state (`created`, `failed`, `destroyed`, `suspended`, ...) ->
  fail loudly with the state printed.

### Flyctl commands and the docs checked

The deploy script uses `flyctl` v0.5.10. The flags were checked against the
current Fly docs and the local `flyctl --help` output:

| Command | Flags used | Docs |
| --- | --- | --- |
| `flyctl deploy` | `--remote-only`, `--build-only`, `--push`, `--image-label`, `--build-arg`, `--config`, `--app` | <https://fly.io/docs/flyctl/deploy/> |
| `flyctl auth docker` | none | local `flyctl auth docker --help`; the token is read from `FLY_API_TOKEN` and never printed |
| `docker buildx imagetools create` | `--prefer-index=false`, `--tag` | <https://docs.docker.com/reference/cli/docker/buildx/imagetools/create/> |
| `flyctl machine list` | `--app`, `--json` | <https://fly.io/docs/flyctl/machine-list/> |
| `flyctl machine update` | `--app`, `--image`, `--skip-start`, `--yes` | <https://fly.io/docs/flyctl/machine-update/> |

`flyctl machine status` in v0.5.10 has **no `--json` flag** (the current
reference lists only `--app`, `--config`, `--display-config`, `--help`:
<https://fly.io/docs/flyctl/machine-status/>). The script therefore verifies
from `machine list --json`, which returns the same Machine object, including
`config.image`, `state`, `config.restart.policy`, `config.auto_destroy` and
`config.services`. `flyctl machine status <id> --app ...` remains available for
a human-readable confirmation.

`--skip-start` is documented as "Updates machine without starting it" and
`--yes` accepts the non-interactive confirmation. A plain `flyctl deploy`
release is never used: it can start the Machine, change its config or create
extra Machines.

### Keeping the `worker` label current

`flyctl deploy --image-label` in v0.5.10 accepts one label. The script builds the
immutable label `sha-<12>` first. **After** the Machine update has been verified,
it copies that manifest to the moving `worker` label with
`docker buildx imagetools create --prefer-index=false`. `--prefer-index=false`
preserves the single-image manifest instead of wrapping it in a new manifest
list. This is a registry-side manifest copy (no layer pull, no second build).

The `worker` label is a legacy convenience, not the deployment source of truth.
The `sha-<12>` tag is the source of truth. If either `flyctl auth docker` or
`docker buildx imagetools create` fails, the script prints a clear WARNING,
writes the failure to the job summary, and **still exits 0**; the Machine is
already updated and verified on `sha-<12>`. An `image_tag` rollback skips the
label step entirely. A later re-run can move the label; the Machine does not
need to be touched again.

## First live run

1. Merge the workflow files and the deploy script to `main` (CI must be green
   for that commit).
2. Open **Actions -> Deploy worker -> Run workflow**:
   - `ref`: `main`
   - `image_tag`: empty
   - `dry_run`: `true`
   Inspect the printed build, update, verify and label commands. No Fly or
   Docker call is made.
3. Run it again with `dry_run=false` and approve the `production` environment
   if reviewers are configured.
4. Confirm the job summary shows the new `sha-<12>` image, the previous image,
   machine `8365e4f7904568`, final state `stopped`, and the worker-label status.
   A label failure is a warning, not a failed deploy; `sha-<12>` is the source
   of truth. Confirm the worker did not start; the machine should still be
   stopped after the run.

Manual dispatch does not re-run CI, so check the `ref` branch's CI run first.
This is also how a pre-merge branch (for example the P-IMG branch) can be built
and deployed through the same script before it lands on `main`.

The first run may take longer than later runs because the pip cache and the
Fly remote builder cache are cold.

## Rollback

Every deploy prints and writes the exact previous image and this command:

```bash
flyctl machine update <machine-id> --app cosmetics-media-worker \
  --image <previous-image> --skip-start --yes
```

To roll back through GitHub:

1. Run the **Deploy worker** workflow manually.
2. Set `image_tag` to the previous tag (for example
   `deployment-01M7A8R7HRBJYND071JTF5S1PC` or `sha-<12>`).
3. Leave `ref` at `main` (the checked-out code is irrelevant when the build is
   skipped) and set `dry_run=false`.
4. Approve the `production` environment if reviewers are configured.

The script skips the build, discovers the worker Machine, waits for it to be
stopped, updates only the image, and verifies the same five fields. It never
starts the Machine and it does not run the worker-label step; the supplied
`image_tag` remains the source of truth.

## Manual order for changes that touch the database

1. Apply the SQL migration by hand in Supabase, in the documented order.
2. Merge the backend change to `main`; CD builds and updates the stopped worker.
3. The frontend ships through the existing Vercel GitHub integration on the
   same merge. Vercel is not part of this pipeline.

If a migration must exist before the new worker runs, step 1 is mandatory
before step 2. CI only warns; it cannot enforce this.

## P-IMG manual deploy (historical)

The P-IMG work on `fix/audit-nov13-r5` was deployed manually, not by this
pipeline: image `registry.fly.io/cosmetics-media-worker:94df230` (also labelled
`:worker`, digest `sha256:f7cf2ba3...`), machine `8365e4f7904568`, with the
previous image `registry.fly.io/cosmetics-media-worker:deployment-01M7A8R7HRBJYND071JTF5S1PC`.
This pipeline reproduces that manual procedure and does not retroactively change
it.

## Troubleshooting

### ffmpeg is missing or cannot start

Symptom: the media tests are skipped, or every job fails inside a subprocess and
`ffmpeg -version` prints nothing useful.

Check which binary is used and whether it actually runs (PowerShell):

```powershell
where.exe ffmpeg                      # every candidate on PATH; the first one wins
ffmpeg -version; echo $LASTEXITCODE    # 0 means it works
```

On Windows a conda environment ships its own ffmpeg. That copy shadows the system
build, the file exists — so a "does the path exist" check passes — and every call
dies with `0xC0000139` (STATUS_ENTRYPOINT_NOT_FOUND), usually a missing DLL inside
the conda environment. `FFMPEG_PATH` / `FFPROBE_PATH` in `backend/.env` override the
PATH lookup, so state the binary explicitly.

Fix, either way:

- point `FFMPEG_PATH` / `FFPROBE_PATH` in `backend/.env` at a working build, or
- `conda remove ffmpeg` and put a working build on PATH.

CI never sees this: the backend job installs the Ubuntu package, runs
`ffmpeg -version` and `ffprobe -version` as their own steps, and sets `CI=true`, so
`tests/media_tools_guard.py` fails instead of skipping when a binary cannot run.
Locally the same guarantee is one variable: `REQUIRE_MEDIA_TOOLS=1`. Without either
variable the old skip behaviour stays.

### Fly token errors (401/403)

- The token is missing: set the `production` environment secret `FLY_API_TOKEN`.
- The token is not app-scoped: create an app-scoped deploy token for
  `cosmetics-media-worker`; do not use an organisation token.
- The token expired: `fly tokens create deploy -a cosmetics-media-worker
  --name github-ci --expiry 8760h`.
- Never print the token, never pass `--access-token` on a command line and
  never enable `set -x` in CI.

### No Machine or more than one Machine in the `worker` group

The script fails with exit code 3 and lists every machine with its process
group and state. It never guesses. Check:

```bash
flyctl machine list --app cosmetics-media-worker --json
```

Process group membership is `config.metadata.fly_process_group` (or the older
`process_group`). If the group is missing, restore the Machine definition from
`backend/fly.toml`/`docs/fly-worker-image.md`; do not let CD create a Machine.

### Deploy timeout waiting for the worker to stop

The Machine is still `started`, `starting` or `stopping` after
`DEPLOY_WAIT_MIN` (default 25). The script fails and does **not** force-stop.
Check the job logs and the worker's idle exit; wait for the current job to finish,
then re-run the workflow. `WORKER_IDLE_EXIT_SEC` is 60, so a healthy worker
should stop shortly after its queues are empty.

### Build succeeded, but the Machine update failed

The new image is already pushed (`sha-<12>`) and the Machine was not updated.
The label step is not reached. Fix the token/permission problem, then either
re-run the workflow (the build is repeated) or use `workflow_dispatch` with
`image_tag=sha-<12>`, `dry_run=false` to skip the build. The previous image is
printed in the failed run and in the job summary when the update stage was
reached.

`MANIFEST_UNKNOWN` is different: the push succeeded but the Fly registry has not
propagated the manifest to the Machines API yet. The script now retries that
specific error automatically up to **3 attempts** (15 s, then 30 s). A single
`MANIFEST_UNKNOWN` is transient. If it still fails after the third attempt, the
digest is not visible to the Machines service: check that the build/push really
targeted the expected app and tag, then re-run or use the printed rollback
command. The failure message states that the Machine was **not** changed and
includes the exact rollback command.

### `docker buildx` or registry copy failed

The Machine has already been updated and verified on `sha-<12>`; the script
prints a WARNING, writes the status to the job summary, and exits 0. The
`sha-<12>` tag is the source of truth; the `worker` label is only the legacy
manual alias. Fix `docker buildx`/registry auth and re-run (the label step is
retried after the verified update), or move the label later with a second
(cached) Fly remote build without touching the Machine:

```bash
cd cosmetics-video-qc/backend
flyctl deploy --remote-only --build-only --push \
  --image-label worker --build-arg GIT_SHA=<full-sha> \
  --config fly.toml --app cosmetics-media-worker
```

### Verification mismatch

The script prints the expected and actual image, state, restart policy,
`auto_destroy`, services and process group. It exits 5 and does not run the
label step. Do not ignore it: use the printed rollback command, then inspect
the Machine config.

## Test and install notes

- CI uses Python 3.11 (the production image is `python:3.11-slim-bookworm`).
- The local development Python here is 3.13.9, so local suite counts are not a
  perfect match for CI; the CI job is the production-version gate.
- `backend/requirements.lock` was frozen on Windows Python 3.11.15. It **does
  install with pip on Ubuntu 24.04 / CPython 3.11.18**: 134 packages installed,
  and `import tensorflow` plus `import tensorflow_hub` succeeded (TensorFlow
  2.21.0, TensorFlow Hub 0.16.1). The first install downloads about 1.1 GB
  (the `tensorflow` and `tensorflow_cpu` wheels are 572 MB and 274 MB); the
  `setup-python` pip cache makes later runs much faster.
- The lock lists **both** `tensorflow==2.21.0` and `tensorflow_cpu==2.21.0`.
  `pip` happened to install them in an order that imports cleanly, but a `uv`
  install of the same lock did not (mixed shared libraries produced an
  `undefined symbol` on `import tensorflow`). The lock is therefore installable
  with the CI toolchain, but it is still a Windows-frozen lock that should be
  re-frozen on Linux in a separate, reviewed change. Do not re-freeze it here.
- There is no `engines` field in `frontend/package.json` and no `.nvmrc`. CI
  pins Node 22 (the local Node used for the recorded frontend tests). Adding
  `.nvmrc` would also affect Vercel, so it was not added here.
- actionlint is pinned to 1.7.12 and its Linux amd64 tarball is checksum
  verified before running.
- The backend job installs `ffmpeg`/`ffprobe`, matching the worker image, so the
  audio/video tests run in CI instead of skipping. A Windows checkout without
  ffmpeg reports those media tests as skipped; that is a local-environment
  difference, not a CI skip. On a clean Linux runner with the full lock, expect
  about **1,088 passed and 6 skipped** (Supabase integration, Postgres
  migrations, four YAMNet golden tests). Without ffmpeg it is 1,062 passed and
  32 skipped.
- That skip is now opt-in (RUN 12). With `CI=true` or `REQUIRE_MEDIA_TOOLS=1` a
  missing or non-working ffmpeg, ffprobe or PyMuPDF fails the run through
  `tests/media_tools_guard.py`, so a broken install can no longer hide as a skip.
  The backend job runs `ffmpeg -version` and `ffprobe -version` before pytest, and
  the worker logs one ERROR per unusable binary at startup
  (`preprocessor/media_tools.py`).
- The four YAMNet golden-audio tests are guarded by
  `skipif(not GOLDEN_AUDIO_DIR.is_dir())`; the directory is the gitignored
  `Test/ALL VIDEOS` outside the project tree. It is absent on a clean runner,
  so they skip. If the directory is present and the lock is installed, those
  tests try to download YAMNet; the CI dead proxy would fail them loudly instead
  of making a live call.
- No credentials are baked into the worker image. `GIT_SHA` is a non-secret
  build stamp used by the worker audit trail when `.git` is absent; it is also
  available for a future Sentry release stamp.
  `backend/tests/test_worker_image_safety.py` continues to pass.

## Legacy deploy script

`cosmetics-video-qc/deploy.sh` is the legacy EC2/systemd deployment script. It
does not touch Fly and is not used by CI/CD. It is kept for the old host and
must not be adapted for the Fly worker.
