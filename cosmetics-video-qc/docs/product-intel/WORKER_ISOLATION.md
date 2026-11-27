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

## 8a. Sizing for the performance upgrade (CHECKPOINT 9 section E)

### Where the time goes (CHECKPOINT 10 E.1)

Recorded by the worker itself, per phase, wall and CPU seconds. The worker now
writes `<phase>_sec` and `<phase>_cpu_sec` for every phase, so this table is
reproducible with `scripts/product_intel_phase_timings.py`.

**watsans.lk tracked run (21 URLs, 21 records, 22 requests):**

| Phase | Wall s | CPU s | Share of wall |
|---|---|---|---|
| fetch (network, 1 req/s) | 45.79 | 4.59 | 13.1% |
| read previous state | 2.56 | 0.61 | 0.7% |
| prepare offers | 0.01 | 0.00 | 0.0% |
| persist offers | 0.32 | 0.03 | 0.1% |
| events | 0.10 | 0.02 | 0.0% |
| prepare matching | 2.47 | 0.80 | 0.7% |
| **generate candidates** | **153.62** | **109.64** | **44.1%** |
| persist matches | 26.34 | 1.33 | 7.6% |
| total (worker-timed) | 348.21 | 122.3 | 100% |
| whole process, including process start and idle exit | 242.5 | 49.8% avg CPU | — |

The single heaviest phase is **candidate generation: 154 s wall, 110 s CPU**,
because a 21-URL tracked run compares every one of 2,615 store offers against all
1,244 of our variants: 3,253,060 pairs. See `INCREMENTAL_MATCHING.md`.

**cosmetics.lk full scan (1,244 records, 6 requests):**

| Phase | Wall s | CPU s | Share |
|---|---|---|---|
| fetch | 5.73 | 0.23 | 56.3% |
| read previous state | 0.24 | 0.00 | 2.3% |
| prepare our catalogue | 0.45 | 0.05 | 4.4% |
| persist our products | 1.37 | 0.08 | 13.5% |
| persist our variants | 1.92 | 0.11 | 18.9% |
| total (worker-timed) | 10.17 | 0.47 | 100% |
| whole process | 15.0 | 8.6% avg CPU (68.7% peak) | — |

Our own store has no matching phase: it has no competitor offers to match, so
the run is fetch plus persist. Peak RSS for this run was **89.8 MB**, lower than
the watsans run because there is no candidate set in memory.

### Does a tracked run re-match the whole store (E.2)?

**Yes.** A tracked run filters the URLs it fetches, but matching is then called
with every offer in the store:

```
own_variants = repo.list_own_variants()            # 1,244
offers       = repo.list_offers_for_store(store)   # 2,615
generate_candidates(own_variants, offers)          # 3,253,060 pairs
```

All 5,701 stored match rows were touched by the 21-URL run
(`last_seen_scan_id` stamped on every one). This is why a 21-URL run costs 154 s
of candidate generation. It is not a bug in the fetch; it is the matching scope.
`INCREMENTAL_MATCHING.md` is the design note for restricting it, with the risks
and the test plan, and it is **not implemented**.

The existing worker is decided to move from `shared-cpu-2x` / 4 GB to
**performance 2 vCPU / 4 GB**. **Decided, pending: applied by the owner after
all tests pass.** The size is recorded in `backend/fly.toml` and
`fly.worker.toml` (`[[vm]] size = "performance-2x"`, `memory = "4gb"`) and in
`docs/fly-worker-image.md`; CD updates only the Machine image and never the VM
size, so those files alone do not change the live Machine. No Fly command was
run and none is written into a script or CI step. Performance CPUs cost more per
hour than shared; billing still follows the on-demand start and idle exit. Fly's
per-size CPU allowance and throttling behaviour are **to be verified against
current Fly docs**; no price is stated here.

### Measured numbers

Measured on this machine (Windows, local worker, production Supabase over the
network), on 27 Nov 2026, with the code at this checkpoint:

| Run | Wall | Peak RSS | Avg CPU | Peak CPU |
|---|---|---|---|---|
| watsans **tracked** (21 URLs, 5701 candidate matches) | **111.1 s** | **150.1 MB** | **53.0%** | **101.5%** (one core) |
| Previous checkpoint, same tracked shape (246 URLs) | 472 s | 150.5 MB | 25.6% | 98.4% |
| Parse only, one real 482 KB watsans page | 6.22 ms/page | — | — | — |

Memory is flat across run length: 150 MB peak on both a 111 s run and a 472 s
run. CPU averages well under one core because the worker waits on the network
(1 request per second per host, 22 requests in the tracked run).

Full-catalogue watsans is the long case: **up to about 77 minutes**
(4,630 s measured at 2,786 pages). A tracked refresh is **about 2 to 8 minutes**
depending on how many URLs are verified (21 URLs here, 246 at the previous
checkpoint).

### (a) Product Intel as a second process on the same performance machine

| | Value |
|---|---|
| Memory headroom | 150 MB peak of 4,096 MB = **3.7%**. Two processes: about 300 MB, **7.3%** |
| CPU headroom | Product Intel averages 0.53 of a core; the existing worker's Analyzer work is bursty. With 2 vCPU there is about **1.4 cores idle on average** |
| Auto-stop during a long scan | The machine is not idle while the Product Intel process runs, so auto-stop does not stop it. The long watsans scan keeps the machine up for up to 77 minutes, and the existing worker stays up with it |
| Product Intel crash / OOM / CPU spike | **Shared fate.** All processes on a Fly Machine are killed together if the Machine is stopped or restarted; a CPU spike from Product Intel competes for the same 2 vCPU and can slow Analyzer jobs |
| Existing idle exit, reaper, heartbeat | Each process keeps its own idle exit and heartbeat, so both remain accurate. But the Machine no longer stops when the *existing* worker goes idle, because Product Intel keeps it alive |

### (b) A separate Product Intel machine (own process group, own auto-stop)

| | Value |
|---|---|
| Memory headroom | 150 MB of 4,096 MB = **3.7%** on its own Machine; the existing worker keeps its full 4 GB |
| CPU headroom | Each Machine gets its own 2 vCPU. Product Intel's 101.5% peak consumes about half of one Machine's CPU and cannot touch the existing worker's cores |
| Auto-stop during a long scan | This Machine stays up for the scan's duration (up to 77 minutes) and then stops on its own idle exit. The existing worker is unaffected and still stops when *it* is idle |
| Product Intel crash / OOM / CPU spike | Contained. A Product Intel OOM or CPU spike cannot delay or kill an Analyzer job. The next Product Intel scan starts a fresh Machine |
| Existing idle exit, reaper, heartbeat | Untouched. The existing worker's idle exit, reaper and heartbeat run exactly as they do today; the Product Intel heartbeat is a separate settings key |

### Recommendation

**Option (b), a separate Product Intel Machine. Accepted at CHECKPOINT 10.**

The reasons from CHECKPOINT 9 stand:

1. Memory is not the constraint at all (150 MB peak), so the decision is about
   blast radius, not capacity.
2. A 77-minute scan under option (a) keeps the existing worker's Machine up for
   77 minutes even when the Analyzer is idle, which changes the current
   auto-stop economics and contradicts "do not change how the existing worker
   starts or stops".
3. Under option (a) a Product Intel OOM or CPU spike can take Analyzer jobs down
   with it. Under option (b) it cannot.
4. The existing idle exit, reaper and heartbeat need no change under (b), which
   is the TOP RULE.

### Smallest performance size that fits (CHECKPOINT 10 E.4)

The worker is **single-threaded**. It runs one store scan at a time in one
process with one thread; page fetches are sequential per host (1 request per
second) and the CPU work (candidate generation, JSON-LD parse) is a single
Python loop. Measured peak CPU is **101.5%**, which is one core fully busy, and
never more. **A second vCPU adds nothing to this process**: the queue drains no
faster, because there is nothing to run in parallel.

| Resource | Measured | Recommended size | Headroom |
|---|---|---|---|
| Peak RSS | **150.0 MB** | **512 MB** | 29% used at peak, under the 60% target |
| Peak CPU | **101.5%** = 1 core | **1 dedicated vCPU** (`performance-1x`) | one core fully used at the peak of candidate generation, idle otherwise |
| Avg CPU | 26–53% of one core | same | the rest is network wait |

**Recommendation: `performance-1x` with 512 MB**. The peak is one core and
150 MB, so a single performance vCPU leaves about 340 MB of memory headroom and
uses the whole core only during candidate generation. A 2 vCPU machine would run
the same single-threaded process with one permanently idle core. If the
performance family's smallest shared memory option is larger than 512 MB, take
the smallest available; memory is not the constraint.

Fly's exact per-size vCPU share, throttling and minimum memory are **to be
verified against current Fly docs** before ordering. No prices are stated.

Future note: if incremental matching (see `INCREMENTAL_MATCHING.md`) ever makes
candidate generation cheap enough that the scan is network-bound end to end,
the correct next lever is more **concurrent hosts**, not more cores, because the
politeness rule already allows different hosts in parallel.

## 8b. Deploy order for the operator (documentation only; I ran nothing)

Do step 1, verify, and only then step 2.

### Step 1: upgrade the existing worker to performance 2 vCPU / 4 GB, alone

Files the operator changes (the size is already edited in this branch, decided,
pending):
- `fly.worker.toml`: the worker Machine's `[[vm]]` size is now
  `size = "performance-2x"`, `memory = "4gb"`; the equivalent manual update is
  `fly machine update --vm-size performance-2x --vm-memory 4096`. Applying it is
  the owner's step after all tests pass.

Deploy and verify:
```bash
fly deploy --app <worker-app> --config fly.worker.toml
fly machine list --app <worker-app>
fly logs --app <worker-app>            # watch one Analyzer job end to end
```
Check afterwards:
- an Analyzer job completes with the same stage statuses as before;
- `settings.__system_worker_heartbeat` keeps updating (sidebar badge stays live);
- `scraper_runs` is still claimed and completed;
- memory and CPU on the Machine dashboard stay far below 4 GB and 2 vCPU.

Rollback: restore the previous `[[vm]]` block in `fly.worker.toml` and redeploy.
No database change is involved.

### Step 2: only after step 1 is verified, add the Product Intel Machine

Files the operator changes (template already in this branch):
- add `fly.product-intel.toml` with one process group,
  `product_intel = "python -m product_intel.worker"`. Do not modify
  `fly.worker.toml` again in this step.

Commands, in order:
```bash
fly deploy --app <worker-app> --config fly.product-intel.toml
fly machine run . --app <worker-app> --region <region> \
  --vm-size performance-2x --vm-memory 4096 \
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
fly machine start <machine-id> --app <worker-app>
fly logs --app <worker-app> --machine <machine-id>
```
Environment variable **names only**; the Supabase, S3 and LLM secrets already on
the app are inherited. Add no Product Intel machine id or wake setting to
Vercel, and no schedule.

Check afterwards:
- the Product Intel Machine claims one `product_intel_scan_jobs` row, logs
  `store scan <domain> <status>: ... timings {...}`, then exits idle after 60 s;
- the existing worker Machine is still in the same state with the same env;
- `settings.__system_worker_heartbeat` is unchanged while no Analyzer or
  Competitor job runs, and the sidebar badge is unchanged;
- `scraper_runs` is still claimed only by the existing worker;
- with no worker running, a queued Product Intel scan shows the waiting message
  in the UI (see 8c).

Rollback:
```bash
fly machine stop <machine-id> --app <worker-app>
fly machine destroy <machine-id> --app <worker-app>
```
Do not run any migration down file. `product_intel_*` tables and API reads
remain; queued scans simply wait. The existing worker, Analyzer, Competitor
Intel, Settings, schedules and global deadlines are untouched.

## 8c. What the user sees when the Scan button queues with no worker

The Scan button never wakes a machine in this release. It queues the scan and
the page states plainly that a worker must pick it up:

- **Scan dialog**, immediately after Scan: *"Scan queued. A Product Intel worker
  picks this up when one is running. No worker is running right now, so it waits
  until one starts."*
- **Page notice** under the header while a scan is queued and no Product Intel
  worker heartbeat is present: *"Scan queued - waiting for a Product Intel
  worker. Start the worker and the scan begins on its own."*
- The **Scan popup** shows the same scan as `Queued`, with its store rows
  `Not checked` (the Stores & Scans tab was removed in CHECKPOINT 11 E).

Badge accuracy during a long job: the existing worker's heartbeat is written by
the existing heartbeat loop, not by job execution, so a long Product Intel job
does not touch it. The Product Intel heartbeat is a separate settings key. Both
were unchanged by this checkpoint.

## 9. Fallback: page chunking (option b)

If a per-run deadline is rejected later, the same separate queue can carry
`details.cursor` and re-enqueue the next page range. That keeps every job under
the global timeout without changing worker behaviour. It is not needed for the
current design because the separate worker owns its deadlines.

## 10. Parse cost (CHECKPOINT 9 section E.1)

Profile of the watsans page parse, one real 482,172-byte product page, 20
iterations, `cProfile`:

| Phase | Time per page |
|---|---|
| Whole `parse_jsonld_page` | **6.22 ms** (median; min 5.93, max 7.01) |
| `strip_tags` (whole page) | 4.90 ms, **77%** of the parse |
| `_json_blocks` (the JSON-LD read that actually supplies every field) | 0.30 ms |
| `visible_stock` | 0.50 ms |
| `_offer` (size, price, stock normalisation) | 0.25 ms |

`strip_tags` exists only to feed the visible-stock fallback. A cheaper
alternative was implemented and measured, then **rejected** because it was both
slower and not equivalent:

| Candidate | Real 482 KB page | Equality on all stored pages |
|---|---|---|
| Scan raw HTML, skip tag interiors | 3.81 ms (vs 2.94 ms) | **not equivalent**: `<div class="out of stock">In stock</div>` returns `True` where the current code returns `False` |
| Strip only the prefix before the first stock phrase | 4.65 ms | equal, but slower: the first phrase is at byte 319,636, so the prefix is most of the page |
| Tag-interior scan over the lowercased page | 4.77 ms | equal on that page, slower |

The parse cost is **not** the scan's bottleneck: it is 6.2 ms of a 105 s store
scan, or about 17 s of a 77-minute full watsans scan across 2,786 pages. Since
no candidate change was both faster and equivalent, the parser is unchanged and
the JSON-LD-first path already skips the expensive `strip_tags` for the fields
that matter.

