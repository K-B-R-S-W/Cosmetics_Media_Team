// C.5 equivalence: snapshot payload vs live compute, strict and expanded.
//
// Usage: node scripts/compare_product_intel_snapshot.mjs

import { createClient } from "@supabase/supabase-js";

import { loadOverviewData } from "../src/lib/productIntel/server.js";
import {
  computeDataVersion,
  computeOverviewPayload,
  readThroughSnapshot,
} from "../src/lib/productIntel/snapshots.js";

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);

function diff(a, b, path = "", out = []) {
  if (JSON.stringify(a) === JSON.stringify(b)) return out;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null ||
    Array.isArray(a) !== Array.isArray(b)
  ) {
    out.push({ path, a, b });
    return out;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) diff(a[key], b[key], path ? `${path}.${key}` : key, out);
  return out;
}

async function main() {
  const dataVersion = await computeDataVersion(supabase);
  const data = await loadOverviewData(supabase);
  const results = {};
  let ok = true;
  for (const trustMode of ["strict", "expanded"]) {
    const live = computeOverviewPayload({
      ownProducts: data.ownProducts,
      ownVariants: data.ownVariants,
      matches: data.matches,
      offers: data.offers,
      stores: data.stores,
      storeHealth: data.storeHealth,
      events: data.events,
      exclusionReasons: data.exclusionReasons,
      trustMode,
    });
    const snapshot = await readThroughSnapshot(supabase, {
      kind: "overview",
      trustMode,
      dataVersion,
      compute: async () => live,
    });
    const strip = (value) => {
      const copy = JSON.parse(JSON.stringify(value));
      delete copy.data_version;
      delete copy.served_from;
      return copy;
    };
    const differences = diff(strip(live), strip(snapshot.payload));
    results[trustMode] = {
      source: snapshot.source,
      diff_count: differences.length,
      sample: differences.slice(0, 5),
    };
    if (differences.length) ok = false;
    console.log(
      trustMode,
      "served_from",
      snapshot.source,
      "diffs",
      differences.length,
      JSON.stringify(differences.slice(0, 3)),
    );
  }
  console.log(ok ? "SNAPSHOT_EQUIVALENT" : "SNAPSHOT_DIFFERS");
  process.exitCode = ok ? 0 : 1;
}

main().catch((error) => {
  console.log("FAILED", error?.message || JSON.stringify(error));
  process.exit(1);
});
