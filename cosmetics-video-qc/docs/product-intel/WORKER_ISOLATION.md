# Product Intel — the single-worker design (CHECKPOINT 17)

Status: implemented in this branch. One worker process and one Fly Machine run
Analyzer, Trends, Competitor Intel **and** Product Intel store scans. The
separate Product Intel Machine/proposal from CHECKPOINT 2–10 is removed; no
machine id, process group, token or environment variable was added for it.

## What changed and why

The owner's decision is one worker and one Machine:

- one Fly Machine, one `python -m worker.runner` process;
- Product Intel jobs run **one at a time**, in-process, after everything else;
- the existing wake (`wakeWorkerSafely`, `ON_DEMAND_WAKE`, `FLY_API_TOKEN`,
  `FLY_APP_NAME`, `FLY_WORKER_MACHINE_ID`) starts that Machine, so a store scan
  needs no second machine id and no separate token;
- the sidebar badge shows the worker as running while it runs a store.

The reason the separate Machine existed was blast radius, not capacity: a
77-minute watsans scan under one machine kept the worker up, and a crash could
take an Analyzer job with it. The owner accepted that trade to remove a second
deployment surface, and the queue order below limits the delay to **one store
at a time**.

## 1. The loop order

`backend/worker/runner.py::WorkerService.run_daemon` per iteration:

1. key reload, interrupted-check retry, the 60 s stale recovery pass;
2. the deployment-pause gate — nothing is claimed while it is on;
3. `scraper_runs` (Trends and competitor scrapes), unchanged;
4. `competitor_check_runs`, unchanged;
5. **Product Intel** — claimed only when `analysis_jobs`, `scraper_runs` and
   `competitor_check_runs` are all empty, and re-checked after **each finished
   store**, so an upload that arrives mid-store waits at most for that store;
6. the daily analysis budget gate (a store scan costs no model spend, so a
   blocked analysis budget does not stop it);
7. the Analyzer claim, unchanged;
8. the idle-exit policy, unchanged in shape — every queue now counts.

`--once` claims at most one store job, the same way it claims at most one
scraper and one analysis job.

## 2. Jobs, claim and domain locking (unchanged)

Product Intel keeps its own table and claim function:

- `public.product_intel_scan_jobs` (migration 033);
- `public.claim_next_product_intel_job(p_worker_id)` — `SECURITY DEFINER`, reads
  only that table, honours `__system_deploy_paused`;
- `public.product_intel_store_scans` for the per-store result rows.

Nothing is written to `scraper_runs`, and the Analyzer claim
(`claim_next_processing_job`) cannot see a Product Intel row. The reverse also
holds: `product_intel/worker.py` never imports `worker.runner` and never names
`scraper_runs`. Only the direction `runner.py -> product_intel.worker` exists.
This is pinned by
`tests/test_product_intel_worker.py::test_product_intel_worker_never_imports_the_existing_worker_or_scraper_queue`.

The one-active-job-per-store unique index is untouched, so a second enqueue for
the same store still becomes `not_checked` ("Scan already running for this
store") without failing the other stores.

## 3. Per-job deadlines

Deadlines live on the job row, written by the enqueue path
(`frontend/src/lib/productIntel/scanPlan.js` and
`backend/product_intel/queue.py`):

| Job | Soft | Hard |
|---|---|---|
| default store | 3600 s | 4200 s |
| watsans.lk full catalogue | 5400 s | 6000 s |
| watsans.lk brand-scoped | 4200 s | 4800 s |
| any tracked refresh | 2400 s | 3000 s |

The runner reads those two columns (`product_intel_job_deadlines`) and never
`WORKER_JOB_HARD_TIMEOUT_SEC` or `WORKER_SCRAPER_HARD_TIMEOUT_SEC`. The soft
value stops the store between requests and marks it Partial; the hard value is
the process-level backstop. The Analyzer, Trends and Competitor Intel deadlines
are unchanged.

## 4. Idle exit and the deploy/budget gates

- `_queues_have_work` counts `analysis_jobs`, `scraper_runs`,
  `competitor_check_runs` **and** queued/running `product_intel_scan_jobs`, so
  the Machine cannot idle-exit mid-store or with a store still queued.
- `_keep_alive_for_gate` logs and resets the idle window when a gate is on, and
  now also reports a queued/running Product Intel job.
- `WORKER_IDLE_EXIT_SEC` is unchanged. A clean exit still writes the
  `clean_exit` / SYSTEM STANDBY heartbeat, so the badge shows Standby.

## 5. Startup recovery and reapers

- Startup recovery gained one entry: `stale product intel jobs`, which calls
  `product_intel.worker.recover_stale_jobs` with the runner's own client. It
  fails a `running` job whose heartbeat is older than
  `PRODUCT_INTEL_STALE_RUNNING_SEC` (default 600 s), fails its store row and
  finalises the parent scan.
- The Analyzer reapers (`_recover_stale_jobs`, `_reap_stale_scrapers`) only
  select `analysis_jobs` / `scraper_runs`. They never read
  `product_intel_scan_jobs`; a test pins each method's source.
- While a store runs, the existing 60 s heartbeat thread stamps
  `product_intel_scan_jobs.heartbeat_at`, so a legitimate 90-minute scan is not
  mistaken for a dead one at the next start.

## 6. Heartbeat and the sidebar badge

There is still exactly one system heartbeat key:
`settings.__system_worker_heartbeat`. It keeps updating every 60 s **while a
store runs**, and its payload names the running work:

```json
{
  "system_status": "SYSTEM ONLINE",
  "status": "200 OK",
  "active_work": { "kind": "product_intel", "id": "<job>", "hard_timeout_sec": 6000, ... },
  "running_job_kind": "product_intel"
}
```

`running_job_kind` is one of `analysis`, `scrape`, `product_intel`,
`competitor_check`, or `null` when idle. The health contract treats
`active_work.kind = "product_intel"` like any other work: a fresh heartbeat plus
work inside its hard deadline is **busy**, not a stalled poll loop. The sidebar
badge therefore shows Running for a store scan and Standby only when every queue
is empty and the worker is stopped.

`ProductIntelHeartbeat` may keep writing
`__system_product_intel_worker_heartbeat` for per-job progress; it is no longer
the only thing keeping the badge alive, and it is removed when the job ends.

## 7. SIGTERM

When the Machine receives SIGTERM during a store:

1. `WorkerService._handle_shutdown` sets the Product Intel `SHUTDOWN` event
   instead of exiting at once;
2. `JobControl.should_stop()` returns `shutdown` between page requests, so the
   fetch stops;
3. `process_job` writes the store and job rows as **Partial**
   (`error_message: "Product Intel job stopped"`), finalises the parent scan,
   bumps the data epoch and keeps every offer already stored.

No `running` row is left behind, and nothing already observed is deleted. The
main loop then exits normally.

## 8. Local entry point

`python -m product_intel.worker [--once]` still works and is useful for local
runs and tests. It is no longer the intended production path: the production
process is `python -m worker.runner`, which now claims these jobs itself. The
standalone entry point keeps its own idle exit and signal handling.

## 9. Deployment facts

- No new Fly Machine, process group, machine id, token or environment variable.
- The existing worker Machine's `WORKER_*` settings, its heartbeat key and its
  claim of `analysis_jobs` / `scraper_runs` are unchanged.
- The web app wakes the worker with the existing `wakeWorkerSafely` and the
  existing `ON_DEMAND_WAKE`, `FLY_API_TOKEN`, `FLY_APP_NAME` and
  `FLY_WORKER_MACHINE_ID`.
- `docs/on-demand-worker.md` documents the same flags; nothing Product
  Intel-specific was added to Vercel.

## 10. Measured cost (unchanged)

Measured on 27 Nov 2026 with the code at CHECKPOINT 10, on Windows against the
production Supabase:

| Run | Wall | Peak RSS | Avg CPU | Peak CPU |
|---|---|---|---|---|
| watsans tracked (21 URLs) | 111.1 s | 150.1 MB | 53.0 % | 101.5 % (one core) |
| Previous tracked shape (246 URLs) | 472 s | 150.5 MB | 25.6 % | 98.4 % |
| watsans full catalogue | up to ~77 min (4630 s at 2786 pages) | 150 MB | network-bound | one core |

Memory is flat across run length, and the process is single-threaded, so a store
scan adds about 150 MB and at most one core to the existing worker. Both sit far
inside the worker Machine's size.

## 11. Fallback: page chunking (not needed)

If a per-run deadline is ever rejected, the same queue can carry
`details.cursor` and re-enqueue the next page range. It is not needed now: the
job carries its own deadline and the worker honours it between requests.
