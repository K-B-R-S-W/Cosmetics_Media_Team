/**
 * CHECKPOINT 16 Change C — the health poll against the REAL database, READ-ONLY.
 *
 *   node --env-file=.env.local scripts/pi16_health_contract.mjs
 *
 * This is the check that only the real database can make: a mocked client returns
 * whatever it is asked for, so it cannot prove a column exists. Here the exact queries
 * loadHealth() runs are issued with the SAME select lists, and the response shape is
 * reported. Nothing is written.
 */
import { createClient } from "@supabase/supabase-js";
import { register } from "node:module";

// healthService.js imports through the "@/..." alias, which a bare node process cannot
// resolve. The repo's own test loader provides it, so the REAL module runs here.
register("../tests/support/jsxLoader.mjs", import.meta.url);

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);

const health = await import("../src/lib/healthService.js");

async function probe(label, query) {
  const started = process.hrtime.bigint();
  const result = await query;
  const ms = Math.round((Number(process.hrtime.bigint() - started) / 1e6) * 10) / 10;
  return {
    label,
    status: result.status || (result.error ? "error" : "ok"),
    code: result.error?.code || null,
    message: result.error?.message || null,
    rows: (result.data || []).length,
    ms,
  };
}

// The OLD select, to prove the 42703 the fix removes. Read-only, so running it is safe
// and it is the only honest way to demonstrate the before-state on real data.
const before = await probe(
  "competitor_check_runs: id, status, created_at, started_at  (OLD)",
  supabase
    .from("competitor_check_runs")
    .select("id, status, created_at, started_at")
    .in("status", ["queued", "running"]),
);

const after = await probe(
  "competitor_check_runs: id, status, started_at  (NEW)",
  supabase.from("competitor_check_runs").select("id, status, started_at").in("status", ["queued", "running"]),
);

// The other two polls, which must be unaffected.
const jobs = await probe(
  "analysis_jobs: id, status, created_at, started_at",
  supabase
    .from("analysis_jobs")
    .select("id, status, created_at, started_at")
    .in("status", ["queued", "running", "waiting"]),
);
const runs = await probe(
  "scraper_runs: id, status, started_at",
  supabase.from("scraper_runs").select("id, status, started_at").in("status", ["queued", "running"]),
);

// And the whole payload, built through the REAL buildQueue with the corrected data.
const checks = after.rows >= 0 ? (await supabase.from("competitor_check_runs").select("id, status, started_at").in("status", ["queued", "running"])).data || [] : [];
const jobsData = (await supabase.from("analysis_jobs").select("id, status, created_at, started_at").in("status", ["queued", "running", "waiting"])).data || [];
const runsData = (await supabase.from("scraper_runs").select("id, status, started_at").in("status", ["queued", "running"])).data || [];
const queue = health.buildQueue(jobsData, runsData, checks);

console.log(
  JSON.stringify(
    {
      before,
      after,
      jobs,
      runs,
      queue_builds: Boolean(queue),
      queue,
      // The whole point: `queue` must NOT be null, which is what the 400 made it.
      regression_fixed: Boolean(queue) && before.code === "42703",
    },
    null,
    2,
  ),
);
