# Product Intel — worker isolation design (CHECKPOINT 2)

Status: design implemented in code, not deployed. No change was made to
`backend/worker/runner.py`, `fly.worker.toml`, the global worker deadline or the
idle-exit logic.

## 1. The single-loop risk

`backend/worker/runner.py` processes one scraper run inline, then checks, then
analyzer claims (`runner.py:826-919, 1101-1232`). A 40-90 minute Product Intel
store in that loop would delay Analyzer and competitor work on the same worker.

## 2. What the existing claim would do without isolation

`claim_next_scraper_run` (migration 015) selects the oldest `queued` row from
`public.scraper_runs` with `FOR UPDATE SKIP LOCKED`. It has no run-type filter.
If Product Intel inserted a `queued` row into `scraper_runs`, the existing worker
would claim it before any Product Intel handler existed, and the worker loop
would block or fail on an unknown run type.

**Prevention:** Product Intel does not write to `scraper_runs` at all. It uses:

- `public.product_intel_scan_jobs` (migration 033), a separate queue table;
- `public.claim_next_product_intel_job(p_worker_id)` (migration 033), a separate
  `SECURITY DEFINER` claim function that reads only the new table;
- `python -m product_intel.worker`, a separate process.

The existing claim function and worker file are untouched, so they cannot see a
Product Intel row. This is proven by
`tests/test_product_intel_worker.py::test_product_intel_worker_never_imports_the_existing_worker_or_scraper_queue`
and the unchanged worker tests.

## 3. Preferred topology (option a)

```text
Vercel/API ── insert product_intel_scans
           └ insert product_intel_store_scans
             insert product_intel_scan_jobs (one per store)
             wake the Product Intel Machine (Phase F)

Product Intel worker (separate process / Machine)
  python -m product_intel.worker
  claim_next_product_intel_job -> one store job
  extract -> current state -> events -> matching
  finalize parent scan -> idle exit

Existing worker (unchanged)
  python -m worker.runner
  claims analysis_jobs / scraper_runs / brand_check only
```

Proposed Fly process group for a later, separately approved deploy (not applied
here):

```toml
# fly.product-intel.toml (proposal; do not deploy during RUN 17)
app = "<fly-app>"
primary_region = "<region>"
kill_signal = "SIGTERM"
kill_timeout = "60s"

[build]
  dockerfile = "Dockerfile.worker"
  ignorefile = ".dockerignore"

[processes]
  product_intel = "python -m product_intel.worker"

[[restart]]
  policy = "no"
  processes = ["product_intel"]

[env]
  PYTHONUNBUFFERED = "1"
  PRODUCT_INTEL_WORKER_IDLE_EXIT_SEC = "60"
  PRODUCT_INTEL_WORKER_POLL_SEC = "5"
```

The existing `fly.worker.toml` process group and machine are not edited. A
separate machine id (`FLY_PRODUCT_INTEL_MACHINE_ID`) and a separate server-only
Fly token scope are required before any wake is enabled. The Phase F API must be
able to run with the Product Intel wake disabled; no hosting change is made in
this run.

## 4. Domain-level locking

`product_intel_scan_jobs` has:

```sql
CREATE UNIQUE INDEX ... ON product_intel_scan_jobs (store_id)
WHERE status IN ('queued', 'running');
```

One active job per store, enforced by Postgres. A second enqueue for the same
domain gets a duplicate-key result, which `queue.enqueue_scan` records as
`not_checked` ("Scan already running for this store") without failing the other
stores. The parent scan finalises as Partial if every store was blocked.

`scraper_runs` and its `uq_scraper_runs_active_scope` index remain untouched.

## 5. Per-run deadlines

Deadlines are stored on the job, not in a global environment variable:

- default soft 3600 s, hard 4200 s;
- watsans.lk full 5400/6000 s; watsans brand-scoped 4200/4800 s;
- tracked 2400/3000 s.

The Product Intel worker checks the soft deadline between requests and marks the
store Partial; the hard value is a safety margin. `WORKER_SCRAPER_HARD_TIMEOUT_SEC`,
`WORKER_JOB_HARD_TIMEOUT_SEC`, `WORKER_RECLAIM_AFTER_SEC` and the existing reaper
are unchanged (test:
`test_existing_worker_deadlines_and_heartbeat_key_are_unchanged`).

## 6. Heartbeat and system-status badge

- Existing worker: `worker/runner.py` writes `__system_worker_heartbeat`; the
  sidebar badge reads that key (`frontend/src/lib/healthService.js:73, 107`).
- Product Intel: `ProductIntelHeartbeat` writes
  `__system_product_intel_worker_heartbeat` only. It never writes or deletes the
  existing key.
- Consequence: a 90-minute Product Intel job does not change the existing
  worker's heartbeat or badge. The badge stays accurate for the Analyzer/
  Competitor worker (Standby if that worker is stopped); Product Intel progress
  is shown by its own scan progress UI and, later, its own status chip.
- Tests:
  `test_heartbeat_uses_its_own_key_and_never_touches_the_existing_badge` and
  `test_existing_worker_deadlines_and_heartbeat_key_are_unchanged`.

A live 90-minute clock test needs the disposable dev Supabase project; without
it, the separation is verified by code-path tests and simulated deadline tests.
No production data was used.

## 7. Stop and crash behaviour

- Stop marks queued jobs `stopped` and their store results Partial; a running
  job sees `cancel_requested` or `stop_requested_at` between pages and finishes
  Partial.
- A dead Product Intel worker is recovered by its own
  `recover_stale_jobs`: `running` jobs whose heartbeat is older than
  `PRODUCT_INTEL_STALE_RUNNING_SEC` (default 600 s) become failed, their store
  results failed, and the parent scan finalises. The existing worker's reaper
  never sees these rows.
- No idle-exit logic was changed. The Product Intel worker exits after its own
  `PRODUCT_INTEL_WORKER_IDLE_EXIT_SEC` (default 60 s) with no queued jobs.

## 8. Exact operator deploy steps (documentation only; not run by me)

These steps are for you to run later. No Fly command, machine creation, wake call
or hosting change was made in this run.

1. **Build a separate image label from the existing worker Dockerfile.** From
   `cosmetics-video-qc/backend/`, run the remote build with a separate image label,
   using your own Fly app and a template that adds the new process group:
   `product_intel = "python -m product_intel.worker"`.
2. **Create one separate Machine** for the `product_intel` process group. Do not
   add the process to the existing worker Machine and do not edit
   `fly.worker.toml`. Keep `restart.policy = "no"` and no services.
3. **Set these env values on the new Machine** (the normal backend secrets already
   used by the worker image are enough; do not copy secrets into a report):
   - `PRODUCT_INTEL_WORKER_ID` — a unique value, e.g. `product-intel-sin-1`
   - `PRODUCT_INTEL_WORKER_IDLE_EXIT_SEC=60`
   - `PRODUCT_INTEL_WORKER_POLL_SEC=5`
   - `PRODUCT_INTEL_STALE_RUNNING_SEC=600`
   - `PRODUCT_INTEL_SCAN_SOFT_DEADLINE_SEC=3600`
   - `PRODUCT_INTEL_TRACKED_SOFT_DEADLINE_SEC=2400`
   - `PRODUCT_INTEL_SCAN_HARD_MARGIN_SEC=600`
   - `PRODUCT_INTEL_LOG_LEVEL=INFO`
   - `PRODUCT_INTEL_APIFY_CAP_USD=0`
   - `PRODUCT_INTEL_THUMBNAIL_BACKEND=local`
   Do **not** set `PRODUCT_INTEL_ON_DEMAND_WAKE` or any Product Intel machine id;
   the Phase F API intentionally leaves wake disabled.
4. **Confirm the existing worker is unaffected:** its Machine state, its
   `WORKER_SCRAPER_HARD_TIMEOUT_SEC` / `WORKER_IDLE_EXIT_SEC` env, its
   `__system_worker_heartbeat` timestamp, the sidebar health badge, and its claim
   of `scraper_runs` / `analysis_jobs` must be unchanged. The Product Intel
   Machine writes only `__system_product_intel_worker_heartbeat`.
5. **Manual scan runs:** start the Product Intel Machine, or run
   `python -m product_intel.worker --once` in its console. It claims only
   `product_intel_scan_jobs`; it never claims `scraper_runs`.
6. **Rollback:** stop/destroy only the Product Intel Machine. Do not run any
   migration down file. The `product_intel_*` tables and API reads remain; scans
   simply have no worker until you start it again. The existing worker, Analyzer,
   Competitor Intel, Settings, schedules and global deadlines are untouched.

## 8a. Operator runbook: exact commands, in order

Documentation only. None of these were run by me. Replace `<app>` with your Fly
app name and `<region>` with your region (for example `sin`).

1. **Confirm the cost of the machine size.** Peak measured memory on this
   machine during a watsans tracked run (246 pages, 472 s) was **150.5 MB RSS**,
   average CPU 25.6% (peak 98.4% of one core). A `shared-cpu-1x` with 512 MB
   stays at about 29% of memory at peak, which meets the under-60% target. Do
   not go below 512 MB.

2. **Build the image** (from `cosmetics-video-qc/backend/`, using the existing
   worker Dockerfile; no file in the repo changes):
   ```bash
   fly deploy --app <app> --config fly.product-intel.toml --image-label product-intel-$(date +%Y%m%d-%H%M)
   ```
   The template adds exactly one process group:
   `product_intel = "python -m product_intel.worker"`.

3. **Create one Machine** for that process group, 512 MB:
   ```bash
   fly machine run . --app <app> --region <region> \
     --vm-size shared-cpu-1x --vm-memory 512 \
     --process product_intel --restart no \
     --env PRODUCT_INTEL_WORKER_ID=product-intel-1 \
     --env PRODUCT_INTEL_WORKER_IDLE_EXIT_SEC=60 \
     --env PRODUCT_INTEL_WORKER_POLL_SEC=5 \
     --env PRODUCT_INTEL_STALE_RUNNING_SEC=600 \
     --env PRODUCT_INTEL_SCAN_SOFT_DEADLINE_SEC=3600 \
     --env PRODUCT_INTEL_TRACKED_SOFT_DEADLINE_SEC=2400 \
     --env PRODUCT_INTEL_SCAN_HARD_MARGIN_SEC=600 \
     --env PRODUCT_INTEL_LOG_LEVEL=INFO \
     --env PRODUCT_INTEL_APIFY_CAP_USD=0 \
     --env PRODUCT_INTEL_THUMBNAIL_BACKEND=local
   ```
   Environment variable **names only** are listed here; the Supabase, S3 and
   LLM secrets already present on the worker app are inherited. Do not add any
   Product Intel machine id or wake setting to Vercel.

4. **Start it and watch one job:**
   ```bash
   fly machine start <machine-id> --app <app>
   fly logs --app <app> --machine <machine-id>
   ```
   Expected log lines: a `claim` of one `product_intel_scan_jobs` row, then
   `store scan <domain> <status>: N records ... timings {...}`, then an idle
   exit after 60 s with no queued job.

5. **Health check:**
   ```bash
   fly machine list --app <app>
   fly ssh console --app <app> --machine <machine-id> -C "python -c 'import os;print(bool(os.getenv(\"SUPABASE_URL\")))'"
   ```
   In the database (read-only), `product_intel_scan_jobs` should show no row
   stuck in `running` with an old heartbeat, and `settings` should contain
   `__system_product_intel_worker_heartbeat` only while the worker runs.

6. **Confirm the existing worker is unaffected** (compare before and after):
   - `fly machine list` still shows the existing worker Machine in the same state;
   - its env still has the original `WORKER_SCRAPER_HARD_TIMEOUT_SEC` and
     `WORKER_IDLE_EXIT_SEC`;
   - `settings.__system_worker_heartbeat` keeps the same value/timestamp while no
     Analyzer or Competitor job runs;
   - the sidebar badge is unchanged;
   - `scraper_runs` is still claimed only by the existing worker (Product Intel
     never writes that table).

7. **Rollback:**
   ```bash
   fly machine stop <machine-id> --app <app>
   fly machine destroy <machine-id> --app <app>
   ```
   Do not run any migration down file. `product_intel_*` tables, snapshots and
   API reads remain; queued scans simply wait. The existing worker, Analyzer,
   Competitor Intel, Settings, schedules and global deadlines are untouched.

## 9. Fallback: page chunking (option b)

If a per-run deadline is rejected later, the same separate queue can carry
`details.cursor` and re-enqueue the next page range. That keeps every job under
the global timeout without changing worker behaviour. It is not needed for the
current design because the separate worker owns its deadlines.
