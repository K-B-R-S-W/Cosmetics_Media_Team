/**
 * CHECKPOINT 16 (follow-up) — enqueue a full-catalogue scan of OUR OWN store only.
 *
 *   node --env-file=.env.local scripts/pi16_enqueue_own_store.mjs          # DRY RUN
 *   node --env-file=.env.local scripts/pi16_enqueue_own_store.mjs --yes    # enqueues
 *
 * WHY THIS EXISTS
 *   `pi15_enqueue_scan.mjs` always selects every enabled COMPETITOR store and
 *   deliberately excludes ours, so it cannot be used to rescan cosmetics.lk. This
 *   script does only that one store, and it goes through the SAME `enqueueScan` the
 *   "Scan all" button reaches, so no row is written by hand.
 *
 * SAFETY
 *   * Default is a DRY RUN: it prints what it found and enqueues NOTHING.
 *   * It refuses even with `--yes` when ANY Product Intel scan or job is queued or
 *     running, because a second run would collide with the first. It names them.
 *   * It reports any scan job whose lease looks stale (a worker that stopped
 *     answering), so a lock can be seen rather than silently blocking the queue.
 *   * Read-only apart from the single `enqueueScan` call, which only happens with
 *     `--yes` and only when every guard passes.
 */
import { createClient } from "@supabase/supabase-js";

const CONFIRM = process.argv.includes("--yes");
// A lease is stale when its heartbeat is older than this. The worker itself uses 600s
// (PRODUCT_INTEL_STALE_RUNNING_SEC), so the same threshold is mirrored here.
const STALE_AFTER_SEC = 600;

const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("missing supabase env (NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)");
  process.exit(2);
}

const supabase = createClient(url, key, { auth: { persistSession: false } });
const { enqueueScan } = await import("../src/lib/productIntel/scanQueue.js");

function ageSec(iso) {
  if (!iso) return null;
  const ms = Date.now() - new Date(iso).getTime();
  return Number.isFinite(ms) ? Math.round(ms / 1000) : null;
}

// ---- 1. the own store -------------------------------------------------------
const own = (
  await supabase.from("product_intel_stores").select("id,domain,is_own,is_enabled").eq("is_own", true)
).data || [];

if (own.length !== 1) {
  console.error(
    `expected exactly one own store, found ${own.length}` +
      (own.length ? `: ${own.map((store) => store.domain).join(", ")}` : ""),
  );
  process.exit(2);
}
const store = own[0];
if (store.is_enabled === false) {
  console.error(`refusing: ${store.domain} is disabled, so enqueueScan would reject it anyway`);
  process.exit(2);
}

// ---- 2. anything already in flight -----------------------------------------
// A scan is "in flight" when its own status says queued/running, or when any of its
// store rows still is. Both are read, because the parent can finalise early.
const activeScans = (
  await supabase
    .from("product_intel_scans")
    .select("id,status,mode,scope,created_at")
    .in("status", ["queued", "running"])
    .order("created_at", { ascending: false })
).data || [];

const activeStoreScans = (
  await supabase
    .from("product_intel_store_scans")
    .select("id,scan_id,store_id,status,started_at")
    .in("status", ["queued", "running"])
).data || [];

const activeJobs = (
  await supabase
    .from("product_intel_scan_jobs")
    .select("id,scan_id,store_id,status,worker_id,started_at,heartbeat_at")
    .in("status", ["queued", "running"])
).data || [];

const storeDomains = Object.fromEntries(
  ((await supabase.from("product_intel_stores").select("id,domain")).data || []).map((row) => [
    String(row.id),
    row.domain,
  ]),
);

// ---- 3. stale leases --------------------------------------------------------
// A running job whose worker has not heartbeated within the threshold is a lock held
// by a dead worker. It is REPORTED, never cleared here: closing it is the worker's
// own `recover_stale_jobs` path, and writing that row by hand is forbidden.
const stale = activeJobs
  .filter((job) => String(job.status) === "running")
  .map((job) => {
    const age = ageSec(job.heartbeat_at || job.started_at);
    return {
      store: storeDomains[String(job.store_id)] || String(job.store_id),
      worker: job.worker_id || null,
      started_at: job.started_at || null,
      heartbeat_age_sec: age,
      stale: age === null || age > STALE_AFTER_SEC,
    };
  })
  .filter((job) => job.stale);

const blocking = {
  scans: activeScans.map((scan) => ({
    id: scan.id,
    status: scan.status,
    mode: scan.mode,
    scope: scan.scope,
    created_at: scan.created_at,
  })),
  store_scans: activeStoreScans.map((row) => ({
    scan_id: row.scan_id,
    store: storeDomains[String(row.store_id)] || String(row.store_id),
    status: row.status,
    started_at: row.started_at,
  })),
  jobs: activeJobs.map((job) => ({
    scan_id: job.scan_id,
    store: storeDomains[String(job.store_id)] || String(job.store_id),
    status: job.status,
    worker: job.worker_id || null,
    started_at: job.started_at || null,
  })),
};

// A scan blocked ONLY by a stale lease is still blocked: the enqueue is refused, and
// the report explains that the worker's own recovery will free it.
const blocked = blocking.scans.length + blocking.store_scans.length + blocking.jobs.length > 0;

const report = {
  mode: CONFIRM ? "ENQUEUE" : "DRY RUN",
  own_store: { domain: store.domain, id: store.id, enabled: store.is_enabled !== false },
  in_flight: blocking,
  stale_leases: stale,
  blocked,
};

if (!CONFIRM) {
  console.log(
    JSON.stringify(
      {
        ...report,
        enqueued: false,
        note: blocked
          ? "REFUSED (dry run): work is already in flight. See in_flight above."
          : "A dry run. Re-run with --yes to enqueue one full-catalogue scan of this store.",
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

if (blocked) {
  console.error(
    JSON.stringify(
      {
        ...report,
        enqueued: false,
        note:
          "REFUSED even with --yes: a Product Intel scan or job is queued or running. " +
          "Wait for it, or let the worker close a stale lease, then try again.",
      },
      null,
      2,
    ),
  );
  process.exit(3);
}

const result = await enqueueScan({
  supabase,
  userId: process.env.PRODUCT_INTEL_SCAN_USER_ID || null,
  storeIds: [String(store.id)],
  mode: "full_catalogue",
  scope: "full_catalogue",
});

console.log(
  JSON.stringify(
    {
      ...report,
      enqueued: true,
      scan_id: result?.scan?.id || null,
      store_rows: (result?.stores || []).length,
      apify_enabled_in_scan: result?.scan?.apify_enabled ?? null,
      apify_cap_in_scan: result?.scan?.apify_cap_usd ?? null,
    },
    null,
    2,
  ),
);
