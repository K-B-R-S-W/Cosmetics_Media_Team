/**
 * CHECKPOINT 15 Part C2 — enqueue ONE full-catalogue scan for every competitor.
 *
 *   node --env-file=.env.local scripts/pi15_enqueue_scan.mjs [--dry]
 *
 * It calls the SAME `enqueueScan` the "Scan all" button reaches through
 * POST /api/product-intel/scans, with the same store ids and the same
 * `mode: "full_catalogue"` it sends. No row is written by hand.
 *
 * Our own store is EXCLUDED deliberately: `enqueueScan` is given competitor ids
 * only, and the script prints that decision rather than hiding it.
 *
 * It does NOT start the worker. Run the worker separately (see CHECKLIST), so the
 * scan survives this shell and can be resumed.
 */
import { createClient } from "@supabase/supabase-js";

const dry = process.argv.includes("--dry");
const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);

const { enqueueScan } = await import("../src/lib/productIntel/scanQueue.js");

const stores = (
  await supabase
    .from("product_intel_stores")
    .select("id,domain,is_own,is_enabled,apify_fallback_enabled")
    .eq("is_enabled", true)
    .order("domain")
).data || [];

const own = stores.filter((store) => store.is_own).map((store) => store.domain);
const competitors = stores.filter((store) => !store.is_own);
const apifyEnabled = stores.filter((store) => store.apify_fallback_enabled);

if (apifyEnabled.length) {
  console.error(
    `REFUSING: ${apifyEnabled.map((s) => s.domain).join(", ")} has apify_fallback_enabled. ` +
      "Part B requires no paid path, so nothing was enqueued.",
  );
  process.exit(2);
}

const summary = {
  dry,
  enabled_stores: stores.length,
  competitors: competitors.map((store) => store.domain),
  competitor_count: competitors.length,
  own_store_excluded: own,
  apify_enabled_any: apifyEnabled.length > 0,
};

if (dry) {
  console.log(JSON.stringify({ ...summary, enqueued: false, reason: "--dry" }, null, 2));
  process.exit(0);
}

// A real user id is required by the queue (it records who asked). The scan is the
// owner's authorised run, so it is attributed to the service caller rather than to
// an arbitrary person.
const triggerUser = process.env.PRODUCT_INTEL_SCAN_USER_ID || null;
if (!triggerUser) {
  // The queue accepts a null triggered_by; it is recorded as a system-triggered run.
  console.warn("no PRODUCT_INTEL_SCAN_USER_ID set; the run is recorded as system-triggered");
}

const result = await enqueueScan({
  supabase,
  userId: triggerUser,
  storeIds: competitors.map((store) => String(store.id)),
  mode: "full_catalogue",
  scope: "full_catalogue",
});

console.log(
  JSON.stringify(
    {
      ...summary,
      enqueued: true,
      scan_id: result?.scan?.id || result?.id || null,
      store_rows: (result?.stores || result?.store_scans || []).length,
      status: result?.scan?.status || null,
      // Proven from the payload the worker will read.
      apify_enabled_in_scan: result?.scan?.apify_enabled ?? null,
      apify_cap_in_scan: result?.scan?.apify_cap_usd ?? null,
    },
    null,
    2,
  ),
);
