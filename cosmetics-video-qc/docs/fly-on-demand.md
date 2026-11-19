# Fly on-demand worker (V4)

This document is a template and a runbook. Nothing in this repository calls the
Fly API during tests or deploys; `wakeWorker.js` only calls Fly at runtime when
`ON_DEMAND_WAKE=fly`. No real Fly request was made while writing this document.

## Product shape

The product is on-demand only:

- no Settings toggle;
- no `worker_mode` setting;
- no always-on mode;
- the worker starts only after a queue row exists, and exits itself after
  `WORKER_IDLE_EXIT_SEC` seconds with both queues empty.

## Current hosting split (before Fly)

- Web: Vercel runs Next.js, including the API routes.
- Worker: a Linux host runs systemd unit
  `backend/worker/cosmetics-analyzer-worker.service`, which executes
  `/home/ubuntu/.../venv/bin/python -m worker.runner` from `backend/`.
- Competitor schedule: the single Vercel cron in `frontend/vercel.json` calls
  `/api/cron/competitor-scan`; see the V5 section below.
- `deploy.sh` (at `cosmetics-video-qc/deploy.sh`) refuses a dirty tree, verifies
  the pinned Python 3.11 lock, reads `backend/.env`, pauses the worker claim gate,
  drains for up to 30 minutes, stops systemd, fast-forwards to the approved SHA,
  installs the lock, reinstalls the systemd unit, starts it, and waits for the
  `/api/health` payload. It does **not** deploy to Fly and does not touch Fly
  Machines.

## Machine API contract (verified 2026-11-12)

Sources used:

- <https://docs.fly.io/api/machines/machines/start-machine> (OpenAPI for
  `POST /v1/apps/{app_name}/machines/{machine_id}/start`; `200` returns
  `previous_state`, `migrated`, `new_host`)
- <https://docs.fly.io/machines/api/machines-resource> (start endpoint, bearer
  auth, `auto_destroy`, `restart.policy`, `on-failure` API spelling)
- <https://docs.fly.io/machines/guides-examples/functions-with-machines> ("The
  start API call only returns successfully if the machine is in a stopped state.
  It's safe to call start on a running machine... just call start and ignore the
  error response.")
- <https://docs.fly.io/machines/guides-examples/machine-restart-policy> (`no`,
  `always`, `on-fail`/`on-failure`, and `[[restart]] policy = "no"` in
  `fly.toml`)
- <https://docs.fly.io/machines/guides-examples/managing-machines-with-the-api>
  (base URL `https://api.machines.dev/v1`, `Authorization: Bearer <token>`, and
  response codes `400`, `401`, `404`, `408`, `422`, `5xx`; a Machine with no
  `services` is not managed by the Fly proxy)
- <https://docs.fly.io/security/tokens> and
  <https://docs.fly.io/flyctl/cmd/fly_tokens_create_deploy> (app-scoped deploy
  token, expiry, `--name`)

| Item | Value |
| --- | --- |
| Start endpoint | `POST https://api.machines.dev/v1/apps/{FLY_APP_NAME}/machines/{FLY_WORKER_MACHINE_ID}/start` |
| Auth | `Authorization: Bearer <FLY_API_TOKEN>` (app-scoped token; never `NEXT_PUBLIC_*`) |
| Start a stopped machine | Same POST; a stopped Machine resets its root filesystem and cold-boots |
| Success | `200` (documented) or any `2xx` |
| Already started | The docs do not publish a specific status. The guide says to call start and ignore the error on a running Machine. `wakeWorker.js` treats `400`/`409`/`422` whose body mentions already/running/started/not stopped as success. |
| Unauthorised | `401` (missing/invalid token), `403` (token not allowed). Logged as a clear error; the token is never echoed. |
| Not found | `404` (app or Machine missing). Logged as a clear error. |
| Transient | `408` and `5xx` are retried once; the overall call has a 3 s timeout per attempt. |
| Restart policy | `no` in the Machine config (`[[restart]] policy = "no"` in `fly.toml`) so a clean idle exit stays stopped |
| Auto destroy | `false` (the default). Do **not** create the worker with `fly machine run --rm`; a destroyed Machine cannot be started again. |
| Services | None. No `[http_service]`, no `[[services]]`, no autostart/autostop proxy settings. The proxy does not manage a Machine without services. |

`wakeWorker.js` awaits the start call inside the API route. An un-awaited
`fetch` can be frozen as soon as the serverless response is sent.

### Timeout, retry, and latency

Measured on this workstation with mocked `fetch` (no Fly network):

| Case | Result |
| --- | --- |
| Immediate mocked `202` (200 runs) | 0 ms median, 0.5 ms max |
| Mocked 150 ms Fly API | 152.4 ms median |
| Mocked 50 ms timeout, one retry | 133 ms median |
| Real worst case with the code's 3 s timeout + 150 ms retry pause | ~6.15 s |

So the awaited call normally adds the Fly round-trip (expected ~100-300 ms from a
Vercel region near the app; unmeasured against the real API), and it adds up to
~6.15 s only when both attempts time out. Wake failures are caught by
`wakeWorkerSafely`; they do not change the upload/queue API response or the queue
row.

Vercel/Next options:

- `waitUntil` and Next's `after()` both keep work alive after the response, but
  adopting either changes the current contract: the queue response would return
  before the start completes, and the "wake failure never changes the response"
  guarantee would need a different observability story. Neither is adopted here.
- Awaiting inside the route is the current, simplest choice and matches the
  "start only when work is queued" requirement.

## Machine template

`fly.worker.toml` is a template, not an executed deploy. It has no services and
sets `[[restart]] policy = "no"`. `WORKER_IDLE_EXIT_SEC=60` is in the machine env.
Set the secrets on the Machine with `fly secrets set` (or at create time).

The worker image must contain the backend code and `venv`/Python 3.11
dependencies, work from the backend directory, and run `python -m worker.runner`.
The repository does not build or publish that image.

## Web host secrets (Vercel)

Set these on the Vercel project, never with a `NEXT_PUBLIC_` prefix:

```
ON_DEMAND_WAKE=fly
FLY_API_TOKEN=FlyV1 ...
FLY_APP_NAME=<fly-app>
FLY_WORKER_MACHINE_ID=<machine-id>
```

`FLY_API_TOKEN` is server-only. It is never logged, never returned in a response,
and never sent to the browser. Missing env makes `wakeWorker` throw a clear
"Fly wake is not configured: missing ..." error without making a request.

### Create a scoped token

```bash
fly tokens create deploy -a <fly-app> --name "vercel-worker-wake" --expiry 720h
```

The output starts with `FlyV1 `; keep the whole string. A deploy token is scoped
to one app and is the narrowest token that can start that app's Machines. Store
it only in the web host's server-side secret store. Rotate it on a schedule with
`fly tokens list` / `fly tokens revoke`.

## First test: stop the machine

Do this only after approval, and with the worker machine created and stopped:

```bash
fly machine stop <machine-id> --app <fly-app>
fly machine status <machine-id> --app <fly-app>
```

Expected: `state = stopped`, `restart.policy = no`, `auto_destroy = false`, no
services.

## Manual smoke plan (no model call, run after approval)

1. Stop the worker Machine and confirm `state = stopped`.
2. Queue one test row that needs no model call. The honest zero-cost row is an
   `analysis_jobs` row whose `video_id` has no `videos` row: the worker claims
   it, fails with "Video record not found" before any model call, and marks the
   job failed. Use a clearly marked id.
3. Watch the sidebar state: `Standby` (no queue, no heartbeat) â†’ `Starting`
   (queued, no fresh heartbeat) â†’ `Online` (fresh heartbeat) â†’ `Standby` after
   the idle exit.
4. Confirm the Fly Machine `start` call returns 2xx or an already-started
   response; confirm the first heartbeat appears; confirm the job moves
   `queued` â†’ `running` â†’ `failed`.
5. Let `WORKER_IDLE_EXIT_SEC=60` expire. The worker exits 0 and the Machine stays
   stopped (`restart.policy = no`). It must not restart itself.
6. In a `finally` block, delete only the test row and any test-created
   `videos`/S3 objects. Do not delete shared heartbeat rows or the Machine.

If the Machine does not report a heartbeat within about 3 minutes of the queued
row, the sidebar shows the existing `problem` state with a plain message instead
of an endless `Starting`. The threshold is `STALE_QUEUE_PROBLEM_SEC = 180`.

## Latency chain

Measured from stored timestamps (read-only; no job was run) on the current host:

| Segment | Measured / expected |
| --- | --- |
| Queue insert â†’ job claimed | 6 jobs: min 2.609 s, median 3.326 s, p95 5.902 s. This is the worker's 3 s poll interval on an already-running host. |
| Start API call | Mocked code overhead 0-0.5 ms; a mocked 150 ms API added ~152 ms. Real Fly round-trip is expected ~100-300 ms, unmeasured. |
| First heartbeat | Expected machine boot + Python import + startup recovery; the heartbeat thread's first ping is immediate after startup. Not measured on Fly. |
| Job claimed after online | Expected â‰¤3 s (existing poll interval). Not measured on Fly. |

What is measured: existing queueâ†’claim timestamps, and the local code overhead of
the awaited start call. What is only expected: Fly boot time, the real Fly API
round-trip, the first heartbeat, and Fly queueâ†’claim latency.

## Scheduled competitor scans (V5 H1, built)

The daily trigger is the single Vercel cron in `frontend/vercel.json`:
`0 20 * * *` UTC = 01:30 Sri Lanka time (Hobby may fire anywhere in the
20:00â€“20:59 UTC hour). It calls `/api/cron/competitor-scan`, which is public to
the middleware but accepts only `Authorization: Bearer $CRON_SECRET`.

The route reads the `competitor_schedule` settings row, compares today's Sri Lanka
weekday, checks whether the slot was already stamped, skips a same-type
queued/running run, inserts one `scraper_runs` row, stamps the relevant last
timestamps, and calls `wakeWorkerSafely`. Organic and ads are separate flags:
ads-only uses `competitor_ads` with `details.include_posts=false`; both due share
one ads run and stamp both slots. There is no env weekday/hour fallback.

`docs/on-demand-worker.md` has the full contract. The video-analyzer side is not
scheduled and is not wanted.

## Competitor check runs (P-ADCHECK, 2026-11-19)

`POST /api/competitors/check` inserts one `competitor_check_runs` row
(`kind = "brand_check"`, status `queued`) and then wakes the worker through
`wakeWorkerSafely({ source: "competitors-check", runId, heartbeatFresh })`. The
same pattern is used by the competitors, profiles, ads, analyze and cron routes.
If the worker cannot be woken (disabled/off, missing Fly config, API error), the
route marks the row `failed` with `error_message = "worker unavailable"` and
returns a plain 503 message; it never leaves an orphan queued row.

The worker claims the queued row in-process with the atomic
`competitor_check_runs` update (`queued -> running`, so two workers cannot both
win), then runs `competitors.check_run.run_check` with the same Apify captures
the local CLI uses. The database kind for a progress check is `brand_check`
(migration_021's CHECK allows `brand_check` and `post_refresh`); the route and
runner use the shared `CHECK_RUN_KIND` constants. The job is covered by the
heartbeat `active_work` record with the label `kind = "competitor_check"` (a
heartbeat label, not a database `kind`) and `hard_timeout_sec = 3600` (60
minutes; override with `WORKER_COMPETITOR_CHECK_HARD_TIMEOUT_SEC`). The health
contract treats it as busy until its own timeout, not as an analysis job.

On startup the worker marks any leftover `running` `brand_check` rows `failed`
with `error_message = "interrupted"`; `post_refresh` runs are never touched. On
SIGTERM it marks the active check `interrupted` and exits immediately (143)
instead of waiting for a long Apify call; scraper and analysis jobs keep their
existing graceful behaviour. The idle-exit queue check counts queued/running
`brand_check` rows as work, so the worker neither exits while a check is queued
nor stays asleep when one is
waiting; `post_refresh` rows are excluded because they are a local-only job.

The cooldown ignores `failed` rows and `queued` rows older than 10 minutes that
were never claimed, while still blocking a fresh queued/running row and a recent
completed row. `force: true` bypasses it. The dialog shows "Starting the worker…"
while queued, the real running/completed state afterwards, stops polling after
three minutes if the row was never claimed, and offers an explicit **Run anyway**
button (with the existing cost estimate) after a cooldown or wake failure.

`POST /api/competitors/ads` now also wakes the worker. Post refresh remains
intentionally local-only: its route spawns the local backend and marks the row
refused on Vercel.

## Worker resilience (P-WORKER-RESILIENCE, 2026-11-19)

- Startup recovery (`_recover_stale_jobs`, `_reap_stale_scrapers`,
  `_recover_interrupted_checks`) runs through `db/resilience.py` with 5 attempts
  and jittered backoff (about 0.5, 1, 2, 4 s). Transient `httpx` transport errors and
  PostgREST 502/503/504/520–524 are retried; 4xx errors are never retried. The
  shared client is reset between attempts. If recovery still fails, the worker
  logs the exception type and continues into the polling loop.
- `_recover_interrupted_checks` remains a startup-only action. Until it succeeds
  once, each loop iteration retries it; after the flag flips it never runs again.
- A transient database blip inside the loop sleeps one poll interval and
  continues. Ten continuous minutes of transient DB failure logs an error and
  exits with code 1 so the failure is visible; a single blip never ends the
  worker.
- Queued `brand_check` rows strictly older than `CHECK_STALE_QUEUE_MINUTES` (10)
  are expired to `failed` with `error_message = "expired before the worker could
  run it"` instead of being run. Exactly 10 minutes is still fresh. The guarded
  update filters `id`, `status = queued` and `brand_check` (NULL/empty tolerated);
  `post_refresh` is never touched. Expired rows do not keep the worker alive.
- The "Worker daemon started" log includes `git_sha=<GIT_SHA or unknown>`.
- `SUPABASE_HTTP2` is **not implemented**: supabase-py 2.31.0 does not expose the
  underlying httpx client in `ClientOptions`; postgrest does, but wiring it through
  supabase would require a private attribute hack. No switch was added.
  If one is added later, stage it without starting the stopped machine with
  `fly secrets set SUPABASE_HTTP2=0 --app cosmetics-media-worker --stage` and
  deploy only when you intend to wake it.

## What is deliberately not built here

- No `worker_mode` setting, Settings toggle, or always-on mode was added.
- No `launchBackend` removal; it is still in the production path.
- No Vercel `waitUntil`/`after()` adoption.
- No real Fly API call, deploy, or token was used.
