/**
 * CHECKPOINT 17 — READ-ONLY pre/post baseline.
 *
 *   node --env-file=.env.local scripts/pi17_baseline.mjs before
 *
 * Prints exactly the numbers the owner asked for. Never writes.
 */
import { createClient } from "@supabase/supabase-js";
import { gzipSync } from "node:zlib";

const label = process.argv[2] || "state";
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("missing supabase env");
  process.exit(2);
}
const supabase = createClient(url, key, { auth: { persistSession: false } });

async function count(table, apply = (q) => q) {
  const { count: value, error } = await apply(
    supabase.from(table).select("id", { count: "exact", head: true }),
  );
  if (error) throw new Error(`${table}: ${error.message}`);
  return Number(value || 0);
}

// ---- in-flight work (must be 0) -------------------------------------------
const inFlight = {};
for (const table of ["product_intel_scans", "product_intel_store_scans", "product_intel_scan_jobs"]) {
  inFlight[table] = await count(table, (q) => q.in("status", ["queued", "running"]));
}

// ---- own images -----------------------------------------------------------
const ownVariants = await count("product_intel_own_variants");
const ownVariantImages = await count("product_intel_own_variants", (q) => q.not("image_url", "is", null));
const ownProducts = await count("product_intel_own_products");
const ownProductImages = await count("product_intel_own_products", (q) =>
  q.not("image_source_url", "is", null),
);

// ---- offers with an image, per store (paged, 55k rows) --------------------
async function allOffers() {
  const rows = [];
  let from = 0;
  for (;;) {
    const page = await supabase
      .from("product_intel_offers")
      .select("id,store_id,image_url")
      .order("id")
      .range(from, from + 999);
    if (page.error) throw new Error(page.error.message);
    if (!page.data?.length) break;
    rows.push(...page.data);
    if (page.data.length < 1000) break;
    from += 1000;
  }
  return rows;
}

const stores = (await supabase.from("product_intel_stores").select("id,domain,is_own,platform").order("domain")).data || [];
const offers = await allOffers();
const domainById = Object.fromEntries(stores.map((store) => [String(store.id), store.domain]));
const perStore = {};
for (const offer of offers) {
  const domain = domainById[String(offer.store_id)] || "unknown";
  const entry = perStore[domain] || { total: 0, with_image: 0 };
  entry.total += 1;
  if (offer.image_url) entry.with_image += 1;
  perStore[domain] = entry;
}
const offersPerStore = Object.fromEntries(
  Object.entries(perStore)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([domain, entry]) => [
      domain,
      { ...entry, pct: entry.total ? Math.round((entry.with_image * 1000) / entry.total) / 10 : 0 },
    ]),
);

// ---- matches / review / spend --------------------------------------------
const accepted = await count("product_intel_matches", (q) => q.eq("state", "accepted"));
const pending = await count("product_intel_matches", (q) => q.eq("state", "pending"));
const rejected = await count("product_intel_matches", (q) => q.eq("state", "rejected"));
// The real ledger table is `product_intel_spend_ledger` (migration 037). An earlier
// version of this script queried `product_intel_spend`, which does not exist, so the
// count came back null and looked like "unknown" instead of a real zero.
const spendRows = await count("product_intel_spend_ledger");

// ---- price snapshot payload size -----------------------------------------
const priceRows = await import("../src/lib/productIntel/priceRows.js");
const data = await import("../src/lib/productIntel/data.js");
const server = await import("../src/lib/productIntel/server.js");
const priceData = await server.loadPriceData(supabase);
const built = data.buildPriceRows({
  ownProducts: priceData.ownProducts,
  ownVariants: priceData.ownVariants,
  matches: priceData.matches,
  offers: priceData.offers,
  stores: priceData.stores,
  storeHealth: priceData.storeHealth,
  trustMode: "strict",
  exclusionReasons: priceData.exclusionReasons,
});
const payload = priceRows.toCompactPayload({
  rows: built,
  stores: priceData.stores.filter((store) => !store.is_own),
});
const raw = Buffer.from(JSON.stringify(payload), "utf8");

// ---- worker heartbeat -----------------------------------------------------
const heartbeat = (
  await supabase.from("settings").select("value,updated_at").eq("key", "__system_worker_heartbeat").maybeSingle()
).data;

console.log(
  JSON.stringify(
    {
      label,
      captured_at: new Date().toISOString(),
      in_flight: inFlight,
      own_images: {
        variants_total: ownVariants,
        variants_with_image: ownVariantImages,
        products_total: ownProducts,
        products_with_image: ownProductImages,
      },
      offers_per_store: offersPerStore,
      offers_total: offers.length,
      offers_with_image: offers.filter((offer) => offer.image_url).length,
      matches: { accepted, pending, rejected },
      review_pending: pending,
      spend_rows: spendRows,
      price_rows: built.length,
      price_rows_with_image: built.filter((row) => row.image_url).length,
      payload: {
        columns: payload.columns.length,
        raw_bytes: raw.length,
        raw_kb: Math.round(raw.length / 102.4) / 10,
        gzip_bytes: gzipSync(raw).length,
        gzip_kb: Math.round(gzipSync(raw).length / 102.4) / 10,
      },
      worker_heartbeat: heartbeat?.value ?? null,
      worker_heartbeat_updated_at: heartbeat?.updated_at ?? null,
    },
    null,
    2,
  ),
);
