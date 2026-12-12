# Prediction Checkpoint Scheduler — Operator Rollout Runbook

This runbook governs the staged production rollout of the prediction checkpoint
collection pipeline (`migrations 058–060` + Phase 4 application cutover + Phase 5
`pg_cron`/`pg_net` scheduler).

## Critical Invariants (Read Before Running Any Step)
1. **Worker flag BEFORE cron:** `PREDICTION_CHECKPOINT_WORKER_ENABLED` is worker-side.
   `/api/cron/prediction-checkpoints` wakes the worker whenever jobs are claimable,
   even if the flag is off. **Always enable the flag on the Fly worker BEFORE
   scheduling `pg_cron`**, otherwise the worker wakes on every tick and does nothing.
2. **Checkpoint jobs are the sole actuals collection path:** The legacy on-demand
   feedback pass (`competitors/prediction_feedback.py`, `evaluate_and_log_checkpoints`,
   and `refetch_single_post_metrics`) has been retired. While
   `PREDICTION_CHECKPOINT_WORKER_ENABLED` is off, no checkpoint actuals are collected.
3. **`p_now` is honoured only for `is_test = true` runs.** Non-test runs always use
   database `NOW()`.
4. **Daily Apify spend cap:** Always set `PREDICTION_CHECKPOINT_DAILY_APIFY_BUDGET_USD=1`
   (operator-approved cap; do not rely on the `5.0` USD code default).
5. **No secrets in files or logs:** Create secrets directly in Fly, Vercel, and
   Supabase Vault.

## Estimated Supabase Query Load
| Path | Queries / Idle Tick | 1-min QA (`1,440/day`) | 15-min Prod (`96/day`) |
|---|---:|---:|---:|
| PostgREST (`/api/cron/prediction-checkpoints`) | 4–5 (+1 if claimable > 0) | 5,760–7,200 / day | 384–480 / day |
| Internal Postgres (`trigger_prediction_checkpoint_tick`) | 7 | 10,080 / day | 672 / day |

---

## Rollout Order (One Step at a Time)

### Step 1 — Check Supabase Egress
Confirm current Supabase egress and database load have headroom for the 1-minute QA
window (and steady-state 15-minute schedule) in the Supabase Dashboard.

### Step 2 — Deploy Fly Worker (Flag OFF), Then Vercel Web
1. Ensure `PREDICTION_CHECKPOINT_WORKER_ENABLED=false` on the Fly worker and deploy the
   Phase 4/5 backend image.
2. Set `PREDICTION_CHECKPOINT_CRON_SECRET` on Vercel (generate a strong random secret;
   do not commit or print it) and deploy the Vercel frontend.
3. Verify T4.0 isolation is live:
   - Check worker logs confirm zero `prediction_checkpoint_jobs` queries while flag is off.
   - Confirm `/api/health` and `/api/health/detail` return the exact pre-rollout shape
     (no `checkpointScheduler` key before the first cron tick).

### Step 3 — Enable `pg_cron` & `pg_net` and Create Vault Secrets
In the Supabase SQL Editor (as `postgres`), enable extensions if not already enabled:
```sql
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;
```
Create Vault secrets (replace placeholders with real values directly in the SQL Editor):
```sql
SELECT vault.create_secret('<YOUR_VERCEL_APP_ORIGIN>/api/cron/prediction-checkpoints', 'prediction_checkpoint_cron_url');
SELECT vault.create_secret('<SAME_SECRET_AS_VERCEL_PREDICTION_CHECKPOINT_CRON_SECRET>', 'prediction_checkpoint_cron_secret');
-- Optional (only if Vercel Deployment Protection is enabled):
-- SELECT vault.create_secret('<YOUR_VERCEL_BYPASS_SECRET>', 'prediction_checkpoint_vercel_bypass_secret');
```
Verify secret names exist (never select `decrypted_secret`):
```sql
SELECT name, created_at FROM vault.secrets
WHERE name LIKE 'prediction_checkpoint_%'
ORDER BY name;
```

### Step 4 — Enable Worker Flag & Set Daily Apify Cap (`cosmetics-media-worker`)
The worker is an **on-demand Fly Machine** (`cosmetics-media-worker`, see
`docs/fly-worker-image.md`). Stage the secrets first and apply them to the stopped
Machine with `--skip-start` so it does not boot immediately:
```bash
fly machine status <machine-id> --app cosmetics-media-worker
fly secrets set --stage --app cosmetics-media-worker \
  PREDICTION_CHECKPOINT_WORKER_ENABLED=true \
  PREDICTION_CHECKPOINT_DAILY_APIFY_BUDGET_USD=1
fly machine update <machine-id> --app cosmetics-media-worker --skip-start --yes
fly machine status <machine-id> --app cosmetics-media-worker
```
Confirm the flag and cap are applied (without printing secret values):
1. `fly secrets list --app cosmetics-media-worker` — confirm
   `PREDICTION_CHECKPOINT_WORKER_ENABLED` and
   `PREDICTION_CHECKPOINT_DAILY_APIFY_BUDGET_USD` both show `Deployed` (not `Staged`).
2. `fly machine status <machine-id> --app cosmetics-media-worker` — confirm
   `state=stopped`, `restart.policy=no/never`, `auto_destroy=false`.
3. To confirm the running process reads the flag as `true` before Step 5 (optional
   one-shot wake, zero Apify spend while no jobs are due):
   ```bash
   fly machine start <machine-id> --app cosmetics-media-worker
   fly logs --app cosmetics-media-worker --no-tail
   ```
   The worker boots, runs one poll pass, and exits cleanly back to `stopped` after
   `WORKER_IDLE_EXIT_SEC=60`. On the next Step 7 wake, confirm checkpoint jobs are
   claimed and processed by the worker.

### Step 5 — Install Ops SQL, Schedule 1-Minute QA Cadence, Verify Auth & Ticks
1. Run Sections 1 and 2 of `backend/db/ops/prediction_checkpoint_cron.sql` in the
   Supabase SQL Editor.
2. Run Section 3 (privilege check) and confirm `PUBLIC`, `anon`, and `authenticated`
   all return `false` for table and function privileges.
3. Verify a wrong secret returns `401`:
   ```bash
   curl -i -X POST -H "Authorization: Bearer invalid-secret" \
     "<YOUR_VERCEL_APP_ORIGIN>/api/cron/prediction-checkpoints"
   ```
4. Schedule the 1-minute QA cadence (Section 4 of `prediction_checkpoint_cron.sql`).
5. Wait 2 minutes and verify ticks are dispatched and delivered:
   ```sql
   SELECT * FROM public.prediction_checkpoint_cron_ticks ORDER BY fired_at DESC LIMIT 10;
   SELECT key, value, updated_at FROM public.settings WHERE key = '__system_prediction_checkpoint_cron';
   ```
   Confirm `last_tick_at >= last_cron_run_at` and `/api/health/detail` reports
   `checkpointScheduler.status = "ok"` (a 2-minute delivery grace applies between
   `last_cron_run_at` and `last_tick_at`).

### Step 6 — Stub Matrix QA (Offline / Disposable DB Only — Not Run on Production)
**Skipped on production.** The production worker never passes `use_stub_for_test=True`,
so `is_test = true` rows on production invoke the real scraper (never the stub). The
full stub matrix is covered offline against the disposable local Postgres database by
`backend/tests/test_postgres_checkpoint_stub_matrix.py`.

### Step 7 — Real Public-Post Verification (`is_test = true` Only)
1. Run `backend/db/ops/prediction_checkpoint_qa_real_posts.sql` (operator-provided,
   `is_test = true` runs only) with `PREDICTION_CHECKPOINT_DAILY_APIFY_BUDGET_USD=1`
   active on `cosmetics-media-worker`.
2. Save the returned `test_batch_id` and explicit `prediction_run_id` list.
3. Verify the real scrape succeeds, `apify_run_id` and `apify_cost_usd` are recorded
   on `prediction_checkpoint_jobs`, `prediction_actuals` stores real views/counts,
   `prediction_calibration` and dashboard MAPE remain unchanged (`is_test` isolation),
   and the `$1` daily spend cap is respected.
4. Run Section 1 (Preview) and Section 2 (Guarded Cleanup) of
   `backend/db/ops/prediction_checkpoint_qa_cleanup.sql` using the explicit
   `test_batch_id` and `run_ids` array, and confirm `0` QA rows remain.

### Step 8 — Fault Injection Checks
Verify each failure mode degrades cleanly:
- **Kill worker mid-scrape:** Lease expires after `4 * APIFY_RUN_DEADLINE_SEC + 600`s
  and `sweep_prediction_checkpoint_jobs` / `claim_due_prediction_checkpoint` reclaims
  or fails the job cleanly without duplicate actuals.
- **Two concurrent workers:** `FOR UPDATE OF j SKIP LOCKED` ensures each due job is
  claimed by at most one worker.
- **Wrong cron secret:** `/api/cron/prediction-checkpoints` returns `401`.
- **Endpoint down:** `prediction_checkpoint_cron_ticks` records dispatch while
  `last_tick_at` lags behind `last_cron_run_at`, and `/api/health/detail` reports
  `checkpointScheduler.reason = "tick_not_delivered"` once the 2-minute delivery grace elapses.

### Step 9 — Switch to Production `*/15` Cadence & 24–48h Soak
1. Run the 15-minute schedule switch in Section 4 of `prediction_checkpoint_cron.sql`:
   ```sql
   SELECT cron.unschedule('prediction_checkpoint_tick');
   SELECT cron.schedule(
       'prediction_checkpoint_tick',
       '*/15 * * * *',
       $$SELECT public.trigger_prediction_checkpoint_tick(10000, 14);$$
   );
   ```
2. After 24–48 hours, verify cadence, zero duplicates, and Apify spend:
   ```sql
   SELECT COUNT(*) AS ticks_24h, MIN(fired_at), MAX(fired_at)
   FROM public.prediction_checkpoint_cron_ticks
   WHERE fired_at >= NOW() - INTERVAL '24 hours';

   SELECT prediction_run_id, link_generation, checkpoint, COUNT(*)
   FROM public.prediction_actuals
   GROUP BY 1, 2, 3
   HAVING COUNT(*) > 1;

   SELECT COALESCE(SUM(apify_cost_usd), 0) AS apify_spend_24h
   FROM public.prediction_checkpoint_jobs
   WHERE updated_at >= NOW() - INTERVAL '24 hours';
   ```

### Step 10 — Baseline Comparison
Run `backend/db/ops/prediction_checkpoint_baseline.sql` read-only and compare both
the calibration hash (T0.1 empty-table hash was `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`)
and row counts across `prediction_runs`, `prediction_actuals`, and `prediction_calibration`.

### Step 11 — Link First Real Post
Only after Steps 1–10 pass cleanly, the operator links the first real published post
from the UI.

---

## Rollback
- **Stop scheduling immediately:** `SELECT cron.unschedule('prediction_checkpoint_tick');`
- **Stop collection immediately:** Set `PREDICTION_CHECKPOINT_WORKER_ENABLED=false` on the Fly worker.
- **Database rollback:** Clean rollback via `migration_060_down.sql` → `migration_059_down.sql` →
  `migration_058_down.sql` is ONLY safe while zero `prediction_actuals` rows have
  `link_generation > 0`. Once actuals exist in two generations for the same run,
  **never restore the old application code or drop the generation-scoped unique constraint**.
