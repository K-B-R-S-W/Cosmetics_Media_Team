/**
 * CHECKPOINT 14 D14.7b: cold compute vs snapshot read, measured separately.
 *
 *   node --env-file=.env.local scripts/pi14_dashboard_timing.mjs
 *
 * No row is deleted or rewritten to force a cache miss. Instead the two halves of
 * the route are timed on their own:
 *
 *   COMPUTE  loadDashboardData + buildDashboardSection  (what a miss does)
 *   SNAPSHOT getSnapshot                                (what a hit does)
 *
 * and the real route handler is then called twice to show which path it takes.
 */
import { createClient } from "@supabase/supabase-js";
import { register } from "node:module";

register("../tests/support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL =
  process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);
const serverModule = await import("../src/lib/supabaseServer.js");
serverModule.setServerSupabase(supabase);

const data = await import("../src/lib/productIntel/data.js");
const dashboardLib = await import("../src/lib/productIntel/dashboard.js");
const snapshots = await import("../src/lib/productIntel/snapshots.js");
const route = await import("../src/app/api/product-intel/dashboard/route.js");

function ms(started) {
  return Math.round((Number(process.hrtime.bigint() - started) / 1e6) * 10) / 10;
}

// --- the compute half, twice, so a warm JIT is reported separately from a cold one
const computeTimes = [];
let section = null;
for (let index = 0; index < 2; index += 1) {
  const t = process.hrtime.bigint();
  const loaded = await dashboardLib.loadDashboardData(supabase);
  section = data.buildDashboardSection(loaded);
  computeTimes.push(ms(t));
}

// --- the snapshot half
const readTimes = [];
for (let index = 0; index < 2; index += 1) {
  const t = process.hrtime.bigint();
  await snapshots.getSnapshot(supabase, "dashboard_section", "strict");
  readTimes.push(ms(t));
}

// --- the real handler, twice
const routeCalls = [];
for (let index = 0; index < 2; index += 1) {
  const t = process.hrtime.bigint();
  const response = await route.GET();
  const body = await response.json();
  routeCalls.push({
    ms: ms(t),
    status: response.status,
    available: body.available,
    served_from: body.served_from,
    as_of: body.as_of,
    gaps: (body.biggest_gaps || []).length,
    changes: (body.latest_changes || []).length,
    brands: (body.brands || []).length,
    store_gaps: (body.store_gaps || []).length,
    excluded: body.counts?.gap_excluded_pairs ?? null,
  });
}

const snap = await supabase
  .from("product_intel_snapshots")
  .select("kind,data_version,computed_at")
  .eq("kind", "dashboard_section");

serverModule.setServerSupabase(null);

console.log(
  JSON.stringify(
    {
      compute_ms: computeTimes,
      snapshot_read_ms: readTimes,
      route_calls: routeCalls,
      speedup: computeTimes[1] > 0 ? Math.round((computeTimes[1] / readTimes[1]) * 10) / 10 : null,
      dashboard_section_rows: snap.data,
      section_counts: section?.counts,
      excluded_pairs: section?.counts?.gap_excluded_pairs,
    },
    null,
    2,
  ),
);
