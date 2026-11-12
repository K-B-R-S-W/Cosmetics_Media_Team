# On-demand worker (V2)

## What this changes

Before V2, the analysis worker and the competitor scheduler had to run 24/7.
V2 adds a local-only on-demand mode:

- the worker can exit with code 0 after both queues have been empty for a grace period;
- the web app can wake a local worker after it inserts a queue row;
- a schedule tick can enqueue exactly one competitor run for the weekly slot;
- the competitor scrape button asks for a 7/14/30-day window;
- the Analyzer and Competitors pages show a neutral "starting" note after 10 seconds.

The frontend is hosted on Vercel. Vercel can never spawn a process, so the `fly`
provider starts a pre-created Fly Machine through the Machines API. With every new
flag at its default, behaviour is the old behaviour.

## Components

| Area | File | Responsibility |
|---|---|---|
| Worker loop | `backend/worker/runner.py` | claim jobs/scraper runs, idle exit, `--once`, heartbeat, startup recovery, pause/budget guards |
| Idle policy | `backend/worker/idle_exit.py` | pure grace-period state, no clock or DB |
| Wake hook | `frontend/src/lib/wakeWorker.js` | `off` / `local` / `fly`, lock file (local only), Vercel refusal, Fly start |
| Fly heartbeat guard | `frontend/src/lib/workerHeartbeat.js` | read-only "is a worker already alive?" check before a Fly start |
| Machine template | `fly.worker.toml`, `docs/fly-on-demand.md` | documentation only; never executed by this repository |
| Wake calls | `frontend/src/app/api/analyze/route.js`, `frontend/src/app/api/competitors/route.js` | best-effort wake after the row insert |
| Schedule tick | `backend/competitors/schedule_tick.py` | read the schedule, enqueue one run, never scrape |
| Scheduler flag | `backend/competitors/scheduler.py` | optional immediate run at start-up |
| Weekday normaliser | `backend/competitors/weekday.py` | one cron convention for both scheduler paths |
| Scrape dialog | `frontend/src/app/competitors/ScrapeWindowDialog.jsx` | 7/14/30-day choice |
| Starting note | `frontend/src/app/components/StartingNote.jsx` | 10-second neutral note |

## Flags and defaults

| Variable | Default | Meaning |
|---|---|---|
| `WORKER_IDLE_EXIT_SEC` | unset or `0` | Seconds both queues must stay empty before the worker exits. `0`/unset = never exit (the old behaviour). The worker does not exit while a job is active, the deploy pause gate is on, or the daily budget gate is blocking. |
| `COMPETITOR_SCHEDULER_RUN_ON_START` | `1` (on) | Run the existing immediate competitor scan when `competitors/scheduler.py` starts. `0`/`false`/`off`/`no` disables only that immediate run. |
| `ON_DEMAND_WAKE` | `off` | The only provider switch: `off` does nothing; `local` starts `python -m worker.runner` on this machine with an exclusive lock; `fly` starts the machine named by `FLY_WORKER_MACHINE_ID` in `FLY_APP_NAME` with `FLY_API_TOKEN`. `local` and `fly` also turn on the sidebar/Starting note. |
| `FLY_API_TOKEN` | unset | Server-only app-scoped Fly token. Never `NEXT_PUBLIC_*`, never logged, never returned to the browser. |
| `FLY_APP_NAME` | unset | Server-only Fly app that owns the worker Machine. |
| `FLY_WORKER_MACHINE_ID` | unset | Server-only id of the stopped worker Machine. |
| `NEXT_PUBLIC_ON_DEMAND_WORKER` | `off` | Legacy fallback only. When `ON_DEMAND_WAKE` is unset, `on` behaves like `local`; an explicit `ON_DEMAND_WAKE` always wins. |
| `COMPETITOR_SCHEDULE_WEEKDAY` | `sunday` in `scheduler.py`; unset in the tick falls back to disabled | Weekday with the cron convention: `0` = Sunday, `1` = Monday, … `6` = Saturday. Names and abbreviations are accepted (`sun`, `sunday`, `mon`, `monday`, …), case-insensitive and trimmed. An unknown value logs an error and disables the schedule. |
| `COMPETITOR_SCHEDULE_HOUR` | `3` in `scheduler.py`; `2` in `backend/.env.example` | Local hour (0–23) of the weekly run. Set it explicitly if the two values matter. |
| `COMPETITOR_POSTS_PER_ACCOUNT` | `30` | Item cap per account for the organic scan. The same number becomes the actor `resultsLimit` / `resultsPerPage` / `maxResults`. |
| `BACKEND_PYTHON` | `python` | Executable used by `launchBackend` and by the local wake. On this host `python` is the Anaconda interpreter; there is no project virtualenv. |
| `WORKER_WAKE_LOCK_FILE` | `<backend>/data/worker.wake.lock` | Optional override for the wake lock. Normally leave it unset. |

The settings key `competitor_schedule` is the only settings key `schedule_tick.py`
reads or writes. Its value is:

```json
{
  "enabled": true,
  "weekday": 0,
  "hour": 3,
  "days": 7,
  "last_enqueued_at": "2026-11-15T03:00:00+00:00"
}
```

When the key is missing, the tick falls back to `COMPETITOR_SCHEDULE_WEEKDAY` and
`COMPETITOR_SCHEDULE_HOUR`; if neither exists, the schedule is disabled. A settings
read failure is fail-closed: nothing is inserted and a warning is logged.

## How it works

### Wake hook

1. The API inserts the `analysis_jobs` or `scraper_runs` row first.
2. It calls `wakeWorkerSafely` after the insert.
3. `off` returns immediately.
4. `local` takes an exclusive lock and spawns `python -m worker.runner` detached
   with `WORKER_IDLE_EXIT_SEC` set. The lock is meaningful on one machine only.
5. `fly` POSTs `https://api.machines.dev/v1/apps/{FLY_APP_NAME}/machines/{FLY_WORKER_MACHINE_ID}/start`
   with `Authorization: Bearer $FLY_API_TOKEN` in a server-only request. It uses a
   3-second timeout and one retry; an "already started" response counts as success.
   There is no lock file on Fly because it cannot be shared across machines.
6. Before either stale-queue or upload path calls Fly, it reads the existing
   `__system_worker_heartbeat` settings row. A fresh heartbeat (120 seconds) skips
   the API call entirely. Starting an already-running machine is harmless, so a
   missed guard cannot create a second worker.
7. On Vercel (`VERCEL` set) the local provider refuses before creating a lock.
8. Wake failures are logged and never change the API response or the queue row.
   The token is never included in a log line or an error message.

### Worker idle exit

- Startup still runs stale-job recovery and stale-scraper recovery.
- The loop keeps polling while work exists.
- When both queues are empty, the idle window starts. After the grace period the
  worker re-checks both queues; if they are still empty it stops the heartbeat and
  exits with code 0.
- A job arriving during the grace resets the window.
- A deploy pause or a blocking daily budget keeps the process alive and logs why.
- `--once` performs one pass and exits, for a manual one-shot run.

### Schedule tick

`python -m competitors.schedule_tick`:
- reads `competitor_schedule` (or the env fallback);
- computes the most recent scheduled occurrence;
- if it has not been enqueued, inserts exactly one queued `scraper_runs` row with
  `platform='all'`, `run_type='competitor_posts'`, `source='schedule_tick'` and
  `details.days`;
- writes `last_enqueued_at` back into the same settings value;
- never scrapes and never passes the work to `launchBackend`.

### Scrape window

The Scan Trends Now dialog always sends one of `7`, `14` or `30` days. The API
validates the value (anything else is a 400) and stores it as
`scraper_runs.details.days`. The worker and `run_scraper_run` read that value and
pass it to `ingest_competitor`, which converts it to `from_date`:

- Instagram puts `onlyPostsNewerThan` in the actor input;
- TikTok, YouTube and Facebook keep their existing actor input and filter the
  returned posts after the fetch with `from_date`.

When `days` is absent, `from_date` is `None` and the old behaviour is unchanged.

### Starting note

The status responses expose `onDemandWorker` and the queue timestamp. The flag is
computed server-side by `onDemandWorkerActive(process.env)`: it is on when
`ON_DEMAND_WAKE` is `local` or `fly`. When the row has been queued for more than
10 seconds, the note appears. It disappears as soon as the status moves on. With
the provider off or unset, no note is rendered. The old
`NEXT_PUBLIC_ON_DEMAND_WORKER=on` still works as a fallback when `ON_DEMAND_WAKE`
is unset.

## How to turn it all off

To return to the old operational behaviour:

```
WORKER_IDLE_EXIT_SEC=0
COMPETITOR_SCHEDULER_RUN_ON_START=1
ON_DEMAND_WAKE=off
NEXT_PUBLIC_ON_DEMAND_WORKER=off
```

Do not run `competitors.schedule_tick`. Keep the 24/7 worker and the competitor
scheduler running exactly as before. The scan dialog still sends 7/14/30 days, so
"old behaviour" means the old daemon lifecycle, not the old no-window dialog.

To stop the 24/7 worker itself, stop the service/process that starts
`python -m worker.runner`; V2 does not add a new service manager.

## Local test steps

### Automated

From `backend/`:

```
python -m pytest tests/test_worker_idle_exit.py tests/test_worker_loop_fake_queue.py -q
```

From `frontend/`:

```
node --test tests/wakeWorker.test.mjs
```

The loop test runs the real `WorkerService.run_daemon` in a subprocess against an
in-memory fake queue. It covers one job then exit 0, a second job during the grace,
and the flag unset keeping the loop alive until stopped. The Node test covers the
lock being replaced after the recorded worker process has exited.

### Manual smoke (plan; run only after approval)

1. Stop any existing worker and dev server. Confirm no
   `python -m worker.runner` process and no process on the dev port.
2. Open PowerShell in `frontend/` and set the variables **in the shell only**:
   ```
   $env:ON_DEMAND_WAKE = "local"
   $env:WORKER_IDLE_EXIT_SEC = "20"
   $env:BACKEND_PYTHON = "C:\Users\DEATHSEC\anaconda3\python.exe"
   npm run dev
   ```
   `GET /api/health` shows 503 for the worker in this mode until a wake starts it.
3. Queue a clearly marked test `analysis_jobs` row that needs **no model call**.
   The honest zero-cost path is a row whose `video_id` has no `videos` row: the
   worker claims it, fails with "Video record not found" before any model call, and
   marks the job failed. A completed real job cannot be tested without a model call.
   The upload UI path also creates a `videos` row and an S3 object, so its cleanup is
   larger.
4. Watch for a `python -m worker.runner` process and
   `backend/data/worker.wake.lock`; check the job moves `queued` → `running` →
   `failed`.
5. Click/queue a second item within the 20-second window. The lock must keep one
   worker only; the existing worker should claim the new item.
6. Let the idle grace expire. The worker must exit 0 and the lock must remain until
   the next wake, which replaces it.
7. In a `finally` block, delete only the rows created by the test (the
   `analysis_jobs` row by id, and the `videos`/S3 object if the upload path was
   used), stop the worker if still running, and remove the test lock. Do not delete
   shared heartbeat files.

The spawn uses `process.env.BACKEND_PYTHON || "python"` with cwd
`cosmetics-video-qc/backend`. On this machine `python` is
`C:\Users\DEATHSEC\anaconda3\python.exe`; there is no project virtualenv, so the
global Anaconda environment is used. Cost: zero model calls. Risks: missing Python
dependencies, a stale lock, a worker that claims a different queued row, a fake
video that gets further than expected (hard-stop and kill the worker), and cleanup
that misses an S3 object or a `videos` row.

## Known limits

- The measured 1.3 s is Python import time on this Windows host, not a real cold
  start. Actual start-up on a host is unmeasured.
- A missed wake leaves the queue untouched until the next click, tick or manual
  start. Startup recovery only runs when a process eventually starts.
- One worker at a time is recommended. The wake lock prevents duplicate wakes, but
  `launchBackend` still starts the competitor process and the wake may start a
  worker at the same time. Both use the same atomic `status='queued'` guard, so only
  one can execute a given `scraper_runs` row; the other exits without work.
- The organic scan has no per-run USD cap. `COMPETITOR_POSTS_PER_ACCOUNT` caps items
  per account, and the worker's daily budget gate applies to analysis jobs, not
  scraper runs.
- `schedule_tick` is not scheduled by anything in this repository yet. It needs a
  Windows Task Scheduler task, cron, or a Fly scheduled machine.
- `launchBackend` is still in the production path; it is not removed in V2.

## Behaviour changes to be aware of

- The scan dialog always sends a window of 7, 14 or 30 days. There is no "no
  window" button.
- `days` now reaches the fetch call as `from_date`. Instagram sends
  `onlyPostsNewerThan`; TikTok, YouTube and Facebook filter after the fetch.
- With `days` absent (a direct call or an old queued row), the fetch is unchanged.
- Weekday `0` is Sunday. Before this branch, `scheduler.py` crashed on a numeric
  weekday while the frontend already displayed `0` as Sunday.
- With `NEXT_PUBLIC_ON_DEMAND_WORKER=on`, the note appears only after a real 10-second
  wait; it is not a fake spinner.

## Fly hosting: what is done and what is still manual

Done in this repository:

1. The `fly` provider is implemented in `wakeWorker.js` (start endpoint, bearer
   token, 3-second timeout, one retry, already-started success, redacted errors).
2. `fly.worker.toml` and `docs/fly-on-demand.md` are documentation/templates only.
   They are never executed by this repository.
3. The sidebar/Starting note is driven by the same `ON_DEMAND_WAKE` switch, and a
   fresh heartbeat suppresses a pointless Fly start.
4. `deploy.sh` still deploys the old systemd worker host; it does not deploy Fly.
   See `docs/fly-on-demand.md` for the current split.

Still manual before production:

1. Create the Fly app and the stopped worker Machine from `fly.worker.toml`.
   Restart policy must be `no`; `auto_destroy` must be off.
2. Set the worker secrets/env on the machine, including `WORKER_IDLE_EXIT_SEC=60`,
   and set `ON_DEMAND_WAKE=fly`, `FLY_API_TOKEN`, `FLY_APP_NAME` and
   `FLY_WORKER_MACHINE_ID` on the web host (Vercel), never as `NEXT_PUBLIC_*`.
3. Add a scheduled trigger for `python -m competitors.schedule_tick`
   (report only in this phase; see G8(h) in `docs/fly-on-demand.md`).
4. Remove `launchBackend` from the production path; the wake hook becomes the only
   way work starts.
5. Add monitoring for missed wakes, machine starts, idle exits and the schedule
   tick's `last_enqueued_at`.
