/**
 * CHECKPOINT 15 Part C6 — resume: re-enqueue ONLY the stores that failed, through
 * the same queue function the Scan button uses.
 *
 *   node --env-file=.env.local scripts/pi15_resume_scan.mjs [--dry]
 *
 * Why a new scan instead of editing the old one: the queue has no requeue helper,
 * and writing `product_intel_store_scans.status` by hand would be exactly the
 * hand-written data the owner forbids. `enqueueScan` is the supported path, it is
 * idempotent per store (the parent scan is new, the store rows are new), and it
 * records who asked.
 *
 * The failed stores are read from the FIRST scan, so this is a resume of that run.
 */
import { createClient } from "@supabase/supabase-js";

// CHECKPOINT 15: the scan to resume is passed in, so each round reads the previous round's outcome rather than a hardcoded id.
const FIRST_SCAN = process.env.PI15_RESUME_FROM || process.argv.find((a) => a.startsWith("--from="))?.slice(7);
if (!FIRST_SCAN) { console.error("pass --from=<scan id> or PI15_RESUME_FROM"); process.exit(2); }
const dry = process.argv.includes("--dry");

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);
const { enqueueScan } = await import("../src/lib/productIntel/scanQueue.js");

const stores = (
  await supabase.from("product_intel_stores").select("id,domain,is_own").order("domain")
).data || [];
const domainById = Object.fromEntries(stores.map((store) => [String(store.id), store.domain]));

const firstRows = (
  await supabase
    .from("product_intel_store_scans")
    .select("store_id,status")
    .eq("scan_id", FIRST_SCAN)
).data || [];

// Anything that is not a finished, complete read needs work. `not_checked` means the
// store was skipped because a lock was held, and `partial` means the read stopped
// early — both are unfinished, so both belong in a resume.
const DONE = new Set(["complete"]);
const needsWork = firstRows
  .filter((row) => !DONE.has(String(row.status)))
  .filter((row) => !stores.find((store) => String(store.id) === String(row.store_id))?.is_own);

const alreadyDone = firstRows
  .filter((row) => String(row.status) === "complete")
  .map((row) => domainById[String(row.store_id)]);

const summary = {
  dry,
  first_scan: FIRST_SCAN,
  complete_already: alreadyDone,
  re_enqueue: needsWork.map((row) => ({
    domain: domainById[String(row.store_id)] || row.store_id,
    was: row.status,
  })),
  re_enqueue_count: needsWork.length,
};

if (dry) {
  console.log(JSON.stringify(summary, null, 2));
  process.exit(0);
}

if (!needsWork.length) {
  console.log(JSON.stringify({ ...summary, enqueued: false, reason: "nothing left" }, null, 2));
  process.exit(0);
}

const result = await enqueueScan({
  supabase,
  userId: process.env.PRODUCT_INTEL_SCAN_USER_ID || null,
  storeIds: needsWork.map((row) => String(row.store_id)),
  mode: "full_catalogue",
  scope: "full_catalogue",
});

console.log(
  JSON.stringify(
    {
      ...summary,
      enqueued: true,
      scan_id: result?.scan?.id || null,
      store_rows: (result?.stores || []).length,
      apify_enabled_in_scan: result?.scan?.apify_enabled ?? null,
    },
    null,
    2,
  ),
);
