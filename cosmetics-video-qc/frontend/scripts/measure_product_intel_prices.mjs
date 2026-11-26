// B.5 timing: the client work the browser does on the real compact payload.
//
// Filter, sort and page are pure functions, so this measures exactly what the
// tab runs on each keystroke/selection, on the 1,239-row catalogue.

import { createClient } from "@supabase/supabase-js";

import { buildPriceRows } from "../src/lib/productIntel/data.js";
import { fromCompactPayload, toCompactPayload } from "../src/lib/productIntel/priceRows.js";
import { filterPriceRows, paginate, sortPriceRows } from "../src/lib/productIntel/filters.js";
import { loadPriceData } from "../src/lib/productIntel/server.js";
import { gzipSync } from "node:zlib";

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);

function timed(label, fn, runs = 20) {
  fn();
  const times = [];
  for (let index = 0; index < runs; index += 1) {
    const started = performance.now();
    fn();
    times.push(performance.now() - started);
  }
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)];
  const p95 = times[Math.floor(times.length * 0.95)];
  console.log(
    label.padEnd(28),
    "median",
    median.toFixed(1),
    "ms",
    "p95",
    p95.toFixed(1),
    "ms",
  );
}

async function main() {
  const data = await loadPriceData(supabase);
  const serverRows = buildPriceRows({
    ownProducts: data.ownProducts,
    ownVariants: data.ownVariants,
    matches: data.matches,
    offers: data.offers,
    stores: data.stores,
    storeHealth: data.storeHealth,
    trustMode: "strict",
    exclusionReasons: data.exclusionReasons,
  });
  const payload = toCompactPayload({ rows: serverRows, stores: data.stores });
  const raw = JSON.stringify(payload);
  console.log(
    "PAYLOAD raw_kb",
    (Buffer.byteLength(raw) / 1024).toFixed(1),
    "gzip_kb",
    (gzipSync(Buffer.from(raw)).length / 1024).toFixed(1),
  );

  let decodeMs = 0;
  timed("decode payload", () => {
    const started = performance.now();
    fromCompactPayload(payload);
    decodeMs = performance.now() - started;
  }, 10);

  const { rows } = fromCompactPayload(payload);
  timed("filter status=matched", () => filterPriceRows(rows, { status: "matched" }));
  timed("filter brand=cerave", () => filterPriceRows(rows, { brand: "cerave" }));
  timed("filter minGap=10", () => filterPriceRows(rows, { minGap: 10 }));
  timed("filter q=serum", () => filterPriceRows(rows, { q: "serum" }));
  timed("sort gap_pct desc", () => sortPriceRows(rows, "gap_pct", "desc"));
  timed("sort name asc", () => sortPriceRows(rows, "name", "asc"));
  timed("sort our_price desc", () => sortPriceRows(rows, "our_price", "desc"));
  timed("paginate page 4 size 50", () => paginate(sortPriceRows(rows, "gap_pct"), 4, 50));
  timed(
    "full pipeline (filter+sort+page)",
    () => {
      const filtered = filterPriceRows(rows, { status: "matched" });
      const sorted = sortPriceRows(filtered, "gap_pct", "desc");
      return paginate(sorted, 1, 50);
    },
    20,
  );
  console.log("DECODE_INCLUDED_MS", decodeMs.toFixed(1));
}

main().catch((error) => {
  console.log("FAILED", error?.message || JSON.stringify(error));
  process.exit(1);
});
