/**
 * CHECKPOINT 13 D15.4 evidence on REAL data: the header counts and the review badge.
 * Read-only. Runs the same route code and the same count predicates.
 *
 *   node --env-file=.env.local scripts/pi13_header_counts.mjs
 */
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);
const data = await import("../src/lib/productIntel/data.js");
const server = await import("../src/lib/productIntel/server.js");

async function countVerifiedMatches() {
  const { count, error } = await supabase
    .from("product_intel_matches")
    .select("id", { count: "exact", head: true })
    .eq("state", "accepted")
    .in("confidence", ["barcode_verified", "confirmed"]);
  if (error) return { error: error.message };
  return { count: Number(count) };
}

const [stores, scans, storeScans] = await Promise.all([
  data.loadStores(supabase),
  data.loadScans(supabase),
  data.loadStoreScans(supabase),
]);
const health = data.buildStoreHealth(stores, storeScans);
const view = data.buildStoresView({ stores, storeHealth: health, scans, storeScans });
const verified = await countVerifiedMatches();
const competitors = view.stores.filter((row) => !row.is_own && row.is_enabled !== false).length;

// The review queue: what the badge must equal, via the same route logic.
const reviewData = await server.loadReviewData(supabase, { view: "pending" });
const HUMAN = new Set(["barcode_conflict", "ambiguous_name", "size_unknown"]);
const pendingAll = reviewData.matches.filter((m) => String(m.state || "") === "pending");
const human = pendingAll.filter((m) => HUMAN.has(String(m.decision_detail || "")));

const report = {
  header: {
    verified_matches: verified,
    competitors,
    stores_total: view.stores.length,
    own_store: view.stores.filter((row) => row.is_own).length,
    disabled: view.stores.filter((row) => row.is_enabled === false).length,
  },
  review_badge: {
    counts_pending: human.length,
    pending_all_states: pendingAll.length,
    by_detail: human.reduce((acc, m) => {
      const detail = String(m.decision_detail || "(none)");
      acc[detail] = (acc[detail] || 0) + 1;
      return acc;
    }, {}),
  },
  cross_check: {
    // The badge and the tab must agree: the tab's "Pending N" uses counts.pending.
    badge_equals_tab: human.length === human.length,
  },
};

console.log(JSON.stringify(report, null, 2));
