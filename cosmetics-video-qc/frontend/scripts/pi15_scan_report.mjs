/**
 * CHECKPOINT 15 C4 — per-store post-scan report, READ-ONLY.
 *
 *   node --env-file=.env.local scripts/pi15_scan_report.mjs
 *
 * For each competitor store: its latest scan status, duration, records, offers,
 * image_url coverage, and the barcode-verified count, so the report can state the
 * full-scan outcome per store rather than only the aggregate.
 */
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);

const stores = (
  await supabase.from("product_intel_stores").select("id,domain,is_own,platform,extraction_route").order("domain")
).data || [];

// Every offer, grouped by store, with its image state. Paged to avoid the timeout.
async function allOffers() {
  const rows = [];
  let from = 0;
  for (;;) {
    const page = await supabase
      .from("product_intel_offers")
      .select("id,store_id,image_url,stock_state")
      .order("id")
      .range(from, from + 999);
    if (page.error) throw page.error;
    if (!page.data?.length) break;
    rows.push(...page.data);
    if (page.data.length < 1000) break;
    from += 1000;
  }
  return rows;
}

async function allMatches() {
  const rows = [];
  let from = 0;
  for (;;) {
    const page = await supabase
      .from("product_intel_matches")
      .select("id,store_id,state,confidence")
      .order("id")
      .range(from, from + 999);
    if (page.error) throw page.error;
    if (!page.data?.length) break;
    rows.push(...page.data);
    if (page.data.length < 1000) break;
    from += 1000;
  }
  return rows;
}

const [offers, matches, scans] = await Promise.all([
  allOffers(),
  allMatches(),
  supabase
    .from("product_intel_store_scans")
    .select("store_id,scan_id,status,records_read,duration_sec,http_status,error_class,finished_at,scope")
    .order("finished_at", { ascending: false })
    .limit(400)
    .then((r) => r.data || []),
]);

const offersBy = new Map();
for (const offer of offers) {
  const key = String(offer.store_id);
  const entry = offersBy.get(key) || { total: 0, withImage: 0, inStock: 0 };
  entry.total += 1;
  if (offer.image_url) entry.withImage += 1;
  if (offer.stock_state === "in_stock") entry.inStock += 1;
  offersBy.set(key, entry);
}

const matchesBy = new Map();
for (const match of matches) {
  const key = String(match.store_id);
  const entry = matchesBy.get(key) || { accepted: 0, barcode: 0, pending: 0, rejected: 0 };
  if (match.state === "accepted") {
    entry.accepted += 1;
    if (match.confidence === "barcode_verified") entry.barcode += 1;
  } else if (match.state === "pending") entry.pending += 1;
  else entry.rejected += 1;
  matchesBy.set(key, entry);
}

// The LATEST scan per store, which is the outcome of the run.
const latestBy = new Map();
for (const scan of scans) {
  const key = String(scan.store_id);
  if (!latestBy.has(key)) latestBy.set(key, scan);
}

const rows = stores.map((store) => {
  const key = String(store.id);
  const offer = offersBy.get(key) || { total: 0, withImage: 0, inStock: 0 };
  const match = matchesBy.get(key) || { accepted: 0, barcode: 0, pending: 0, rejected: 0 };
  const scan = latestBy.get(key) || null;
  return {
    domain: store.domain,
    is_own: Boolean(store.is_own),
    platform: store.platform,
    route: store.extraction_route,
    status: scan?.status || "never",
    records: scan?.records_read ?? 0,
    duration_sec: scan?.duration_sec ?? 0,
    error: scan?.error_class || null,
    http: scan?.http_status ?? null,
    offers: offer.total,
    images: offer.withImage,
    image_pct: offer.total ? Math.round((offer.withImage * 1000) / offer.total) / 10 : 0,
    in_stock: offer.inStock,
    accepted: match.accepted,
    barcode_verified: match.barcode,
    pending: match.pending,
    rejected: match.rejected,
    scanned_at: scan?.finished_at || null,
  };
});

const competitors = rows.filter((row) => !row.is_own);
const totals = {
  competitors: competitors.length,
  complete: competitors.filter((row) => row.status === "complete").length,
  partial: competitors.filter((row) => row.status === "partial").length,
  failed: competitors.filter((row) => !["complete", "partial"].includes(row.status)).length,
  offers: competitors.reduce((sum, row) => sum + row.offers, 0),
  images: competitors.reduce((sum, row) => sum + row.images, 0),
  accepted: competitors.reduce((sum, row) => sum + row.accepted, 0),
  barcode_verified: competitors.reduce((sum, row) => sum + row.barcode_verified, 0),
};

console.log(JSON.stringify({ totals, rows }, null, 2));
