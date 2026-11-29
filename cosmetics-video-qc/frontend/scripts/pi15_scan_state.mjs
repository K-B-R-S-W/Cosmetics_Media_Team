/**
 * CHECKPOINT 15 Part C1 — the pre-scan state, READ-ONLY.
 *
 *   node --env-file=.env.local scripts/pi15_scan_state.mjs [label]
 *
 * Run once BEFORE the scan and once AFTER it; the two JSON files are the before and
 * after the report compares. Nothing is written.
 */
import { createClient } from "@supabase/supabase-js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const label = process.argv[2] || "state";
const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);

const server = await import("../src/lib/productIntel/server.js");
const data = await import("../src/lib/productIntel/data.js");

async function count(table, apply = (query) => query) {
  const { count: value, error } = await apply(
    supabase.from(table).select("id", { count: "exact", head: true }),
  );
  if (error) throw error;
  return Number(value || 0);
}

// ---- matches by state ------------------------------------------------------
const stateCounts = {};
for (const state of ["accepted", "pending", "rejected"]) {
  stateCounts[state] = await count("product_intel_matches", (query) => query.eq("state", state));
}

// ---- the approved rule switches -------------------------------------------
// They live in the Python worker (backend/product_intel/experiments.py), so they are
// read from that file rather than reimplemented here — a JS copy could disagree with
// what the worker will actually use.
let flags = null;
try {
  const file = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "backend",
    "product_intel",
    "experiments.py",
  );
  const source = fs.readFileSync(file, "utf-8");
  const read = (name) => {
    const match = source.match(new RegExp(`^${name}\\s*=\\s*(.+)$`, "m"));
    return match ? match[1].trim() : null;
  };
  flags = {
    UNIT_LABEL_RULE: read("UNIT_LABEL_RULE"),
    TITLE_NORMALISATION: read("TITLE_NORMALISATION"),
    BUNDLE_SET_RULE: read("BUNDLE_SET_RULE"),
    EDITION_MATCH_RULE: read("EDITION_MATCH_RULE"),
    DESCRIPTOR_MATCH_RULE: read("DESCRIPTOR_MATCH_RULE"),
  };
} catch {
  flags = null;
}

// ---- the price index and its sample size ----------------------------------
// The index is produced by buildOverview, which is the same function the Overview
// endpoint calls — so this number is the one the page shows, not a re-derivation.
// `computeKpis` takes five positional arguments with two unexported helpers, so
// calling it here would have meant copying its internals.
const priceData = await server.loadPriceData(supabase);
const rows = data.buildPriceRows(priceData);
const overview = data.buildOverview({
  ownProducts: priceData.ownProducts,
  ownVariants: priceData.ownVariants,
  matches: priceData.matches,
  offers: priceData.offers,
  stores: priceData.stores,
  storeHealth: priceData.storeHealth,
  events: [],
  exclusionReasons: {},
  trustMode: "strict",
});
const kpis = overview?.kpis || null;
// buildPriceRows returns `store_ids` and `offers_available`; `store_count` and
// `in_stock_count` exist only in the COMPACT form the browser receives. Reading
// `store_count` here made this report "0 covered" while 699 rows had verified
// stores, so the built shape is used deliberately.
const covered = rows.filter((row) => (row.store_ids || []).length > 0).length;
const coveredInStock = rows.filter((row) => (row.offers_available || 0) > 0).length;
const withGap = rows.filter((row) => Number.isFinite(Number(row.gap_pct)));

// ---- the Review Queue by reason -------------------------------------------
const review = await server.loadReviewData(supabase, { view: "pending" });
const HUMAN = new Set(["barcode_conflict", "ambiguous_name", "size_unknown"]);
const pending = review.matches.filter((match) => String(match.state) === "pending");
const byReason = pending.reduce((acc, match) => {
  const detail = String(match.decision_detail || "(none)");
  acc[detail] = (acc[detail] || 0) + 1;
  return acc;
}, {});

// ---- offers per store, events, images -------------------------------------
const storeById = Object.fromEntries(priceData.stores.map((store) => [String(store.id), store]));
const offersPerStore = {};
for (const offer of priceData.offers) {
  const domain = storeById[String(offer.store_id)]?.domain || "unknown";
  offersPerStore[domain] = (offersPerStore[domain] || 0) + 1;
}
const events = await count("product_intel_events");
const offersTotal = priceData.offers.length;
const offersWithImage = priceData.offers.filter((offer) => offer.image_url).length;

// ---- last scan time per store --------------------------------------------
const storeScans = await data.loadStoreScans(supabase);
const lastScan = {};
for (const scan of storeScans) {
  const domain = storeById[String(scan.store_id)]?.domain;
  if (!domain) continue;
  const at = scan.finished_at || scan.started_at;
  if (at && (!lastScan[domain] || String(at) > String(lastScan[domain]))) lastScan[domain] = at;
}

// ---- spend ---------------------------------------------------------------
const spend = await supabase
  .from("product_intel_spend")
  .select("id,status,estimated_usd,created_at")
  .order("created_at", { ascending: false })
  .limit(50);

const report = {
  label,
  captured_at: new Date().toISOString(),
  matches: stateCounts,
  own_products: priceData.ownProducts.length,
  own_variants: priceData.ownVariants.length,
  price_index: kpis?.competitor_price_index ?? null,
  price_index_sample: kpis?.price_position?.denominator ?? null,
  matching_coverage: kpis?.matching_coverage ?? null,
  rows_total: rows.length,
  covered_rows: covered,
  covered_rows_in_stock: coveredInStock,
  rows_with_gap: withGap.length,
  review_pending: pending.length,
  review_by_reason: byReason,
  offers_total: offersTotal,
  offers_with_image: offersWithImage,
  image_coverage_pct: offersTotal ? Math.round((offersWithImage * 1000) / offersTotal) / 10 : 0,
  offers_per_store: offersPerStore,
  events,
  last_scan_by_store: lastScan,
  spend_rows: spend.data?.length ?? 0,
  spend_total_usd: (spend.data || []).reduce(
    (total, row) => total + Number(row.estimated_usd || 0),
    0,
  ),
  rule_flags: flags,
};

console.log(JSON.stringify(report, null, 2));
