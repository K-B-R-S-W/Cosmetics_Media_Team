# On-demand worker (V2)

## What this changes

Before V2, the analysis worker and the competitor scheduler had to run 24/7.
V2 adds a local-only on-demand mode:

- the worker can exit with code 0 after both queues have been empty for a grace period;
- the web app can wake a local worker after it inserts a queue row;
- a schedule tick can enqueue exactly one competitor run for the weekly slot;
- the competitor scrape button asks for a 7/14/30-day window;
- the Analyzer and Competitors pages show a neutral "starting" note after 10 seconds.

The frontend is hosted on Vercel. Vercel can never spawn a process, so `fly` is a
placeholder in this phase. With every new flag at its default, behaviour is the old
behaviour.

## Components

| Area | File | Responsibility |
|---|---|---|
| Worker loop | `backend/worker/runner.py` | claim jobs/scraper runs, idle exit, `--once`, heartbeat, startup recovery, pause/budget guards |
| Idle policy | `backend/worker/idle_exit.py` | pure grace-period state, no clock or DB |
| Wake hook | `frontend/src/lib/wakeWorker.js` | `off` / `local` / `fly`, lock file, Vercel refusal |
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
| `ON_DEMAND_WAKE` | `off` | `off` does nothing; `local` starts `python -m worker.runner` on this machine with an exclusive lock; `fly` throws `not implemented` and is reserved for the later hosting phase. |
| `NEXT_PUBLIC_ON_DEMAND_WORKER` | `off` | `on` shows the "Starting the analyzer… this can take up to a minute." note after a job has been queued for more than 10 seconds. |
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
3. `off` returns immediately; `local` takes an exclusive lock and spawns
   `python -m worker.runner` detached with `WORKER_IDLE_EXIT_SEC` set; `fly` throws.
4. A second click sees the lock. If the recorded PID is alive, it does not spawn a
   second worker. If the PID has exited, the stale lock is replaced and the next
   wake can spawn.
5. On Vercel (`VERCEL` set) the local provider refuses before creating a lock.
6. Wake failures are logged and never change the API response or the queue row.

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

The status responses expose `onDemandWorker` and the queue timestamp. When
`NEXT_PUBLIC_ON_DEMAND_WORKER=on` and the row has been queued for more than 10
seconds, the note appears. It disappears as soon as the status moves on. With the
flag off or unset, no note is rendered.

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

## What is left for hosting on Fly

1. Implement the `fly` wake provider (`startFly`): start a Fly Machine for the
   worker, authenticate with a token, make it idempotent, and wait for readiness.
2. Define the machine config: image, size, region, env, volumes, restart policy and
   a hard stop so a machine cannot run forever.
3. Add a scheduled machine or Fly cron for `python -m competitors.schedule_tick`.
4. Add the Vercel environment variables (`ON_DEMAND_WAKE=fly`, Fly app/machine IDs,
   Fly API token) and a token-handling/rotation plan. Never expose the token through
   `NEXT_PUBLIC_*`.
5. Remove `launchBackend` from the production path; the wake hook becomes the only
   way work starts.
6. Keep the Vercel refusal in `wakeWorker.js`; the web app never starts a process.
7. Add monitoring for missed wakes, machine starts, idle exits and the schedule
   tick's `last_enqueued_at`.
