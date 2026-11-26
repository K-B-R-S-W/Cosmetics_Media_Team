// B.4 equivalence: the column payload round-trip + local filter/sort/paginate
// versus the server path (buildPriceRows + priceResponse), strict and expanded,
// 13 filter/sort combinations.
//
// Usage: node scripts/compare_product_intel_prices.mjs

import { createClient } from "@supabase/supabase-js";

import { buildPriceRows, priceResponse } from "../src/lib/productIntel/data.js";
import { fromCompactPayload, toCompactPayload } from "../src/lib/productIntel/priceRows.js";
import { filterPriceRows, paginate, sortPriceRows } from "../src/lib/productIntel/filters.js";
import { loadPriceData } from "../src/lib/productIntel/server.js";

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);

const COMBOS = [
  { label: "default", params: "sort=gap_pct&dir=asc" },
  { label: "gap desc", params: "sort=gap_pct&dir=desc" },
  { label: "gap lkr", params: "sort=gap_lkr&dir=asc" },
  { label: "brand asc", params: "sort=brand&dir=asc" },
  { label: "name desc", params: "sort=name&dir=desc" },
  { label: "our price desc", params: "sort=our_price&dir=desc" },
  { label: "offer count desc", params: "sort=offer_count&dir=desc" },
  { label: "status matched", params: "status=matched&sort=gap_pct" },
  { label: "status excluded", params: "status=excluded&sort=name" },
  { label: "position cheaper", params: "position=competitor_cheaper&sort=gap_pct&dir=asc" },
  { label: "min gap 10", params: "minGap=10&sort=gap_pct" },
  { label: "page 2 size 25", params: "page=2&pageSize=25&sort=gap_pct" },
  { label: "stock in + edition same", params: "stock=in_stock&edition=same&sort=our_price" },
  { label: "brand + q", params: "brand=cerave&q=serum&sort=our_price&dir=desc" },
];

function localResponse(rows, paramsString) {
  const params = new URLSearchParams(paramsString);
  const filters = {
    brand: params.get("brand") || "",
    store: params.get("store") || "",
    status: params.get("status") || "",
    position: params.get("position") || "",
    stock: params.get("stock") || "",
    minGap: params.get("minGap") ? Number(params.get("minGap")) : null,
    edition: params.get("edition") || "",
    family: params.get("family") || "",
    q: params.get("q") || "",
  };
  const filtered = filterPriceRows(rows, filters);
  const sorted = sortPriceRows(filtered, params.get("sort") || "gap_pct", params.get("dir") || "asc");
  return paginate(sorted, params.get("page") || 1, params.get("pageSize") || 50);
}

// Per-offer detail is intentionally absent from the compact payload; the
// expanded row re-fetches it. Everything the parent table renders is compared.
function project(row) {
  return {
    id: row.id,
    name: row.name,
    brand_key: row.brand_key,
    brand: row.brand,
    sku: row.sku,
    family_key: row.family_key,
    our_price: row.our_price,
    our_regular: row.our_regular,
    our_sale: row.our_sale,
    our_stock: row.our_stock,
    status: row.status,
    offers_available: row.offers_available,
    offers_total: row.offers_total,
    cheapest: row.cheapest,
    difference_lkr: row.difference_lkr,
    gap_pct: row.gap_pct,
    gap_lkr: row.gap_lkr,
    unit_price: row.unit_price,
    confidence: row.confidence,
    positions: [...(row.positions || [])].sort(),
    store_ids: [...(row.store_ids || [])].sort(),
    stock_states: [...(row.stock_states || [])].sort(),
    editions: [...(row.editions || [])].sort(),
    max_cheaper_gap_pct: row.max_cheaper_gap_pct,
  };
}

async function main() {
  const data = await loadPriceData(supabase);
  const competitorStores = data.stores.filter((store) => !store.is_own);
  let failures = 0;
  let strictBytes = 0;

  for (const trustMode of ["strict", "expanded"]) {
    const serverRows = buildPriceRows({
      ownProducts: data.ownProducts,
      ownVariants: data.ownVariants,
      matches: data.matches,
      offers: data.offers,
      stores: data.stores,
      storeHealth: data.storeHealth,
      trustMode,
      exclusionReasons: data.exclusionReasons,
    });
    const payload = toCompactPayload({ rows: serverRows, stores: competitorStores });
    const bytes = Buffer.byteLength(JSON.stringify(payload));
    if (trustMode === "strict") strictBytes = bytes;
    const restored = fromCompactPayload(payload);
    console.log(
      trustMode,
      "payload_kb",
      (bytes / 1024).toFixed(1),
      "rows",
      restored.rows.length,
    );

    for (const combo of COMBOS) {
      const params = new URLSearchParams(combo.params);
      const server = priceResponse(serverRows, params, { stores: competitorStores });
      const local = localResponse(restored.rows, combo.params);
      const same =
        JSON.stringify(server.rows.map(project)) ===
          JSON.stringify(local.rows.map(project)) &&
        server.total === local.total &&
        server.page === local.page &&
        server.pages === local.pages;
      if (!same) {
        failures += 1;
        const index = server.rows.findIndex(
          (row, position) =>
            JSON.stringify(project(row)) !== JSON.stringify(project(local.rows[position])),
        );
        console.log(
          trustMode,
          combo.label,
          "DIFF at",
          index,
          "server",
          JSON.stringify(server.rows[index] && project(server.rows[index])),
          "local",
          JSON.stringify(local.rows[index] && project(local.rows[index])),
        );
      } else {
        console.log(trustMode, combo.label, "IDENTICAL", server.total, "rows");
      }
    }
  }
  const gz = await import("node:zlib");
  console.log("STRICT_PAYLOAD_BYTES", strictBytes, "gzip_estimate_kb", (
    gz.gzipSync(Buffer.from(JSON.stringify({}))).length / 1024
  ).toFixed(2));
  console.log(failures ? `PRICE_EQUIVALENCE_FAILED ${failures}` : "PRICE_EQUIVALENT");
  process.exitCode = failures ? 1 : 0;
}

main().catch((error) => {
  console.log("FAILED", error?.message || JSON.stringify(error));
  process.exit(1);
});
