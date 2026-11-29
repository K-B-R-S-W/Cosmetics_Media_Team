/**
 * CHECKPOINT 15 A1/A2 — the REAL brands route handler on the REAL database.
 *
 *   node --env-file=.env.local scripts/pi15_brands_contract.mjs
 *
 * This calls the route module directly, so it proves what a browser gets: the
 * snapshot invalidation, the excluded rows, the group counts and the default
 * ordering. It reads only; the route may write its own snapshot, which is the
 * behaviour under test.
 */
import { createClient } from "@supabase/supabase-js";
import { register } from "node:module";

register("../tests/support/jsxLoader.mjs", import.meta.url);
process.env.NEXT_PUBLIC_SUPABASE_URL =
  process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);
const serverModule = await import("../src/lib/supabaseServer.js");
serverModule.setServerSupabase(supabase);
const route = await import("../src/app/api/product-intel/brands/route.js");
const text = await import("../src/lib/productIntel/text.js");
const dataUtil = await import("../src/lib/productIntel/data.js");
const snapshots = await import("../src/lib/productIntel/snapshots.js");

async function call(query = "") {
  const started = process.hrtime.bigint();
  const response = await route.GET(
    new Request(`http://local/api/product-intel/brands${query}`),
  );
  const body = await response.json();
  return {
    status: response.status,
    ms: Math.round((Number(process.hrtime.bigint() - started) / 1e6) * 10) / 10,
    body,
  };
}

const plain = await call("");
const again = await call("");
const noCompetitor = await call("?group=none");
const all = await call("?group=all");

const stores = dataUtil.loadStores ? await dataUtil.loadStores(supabase) : [];
const keys = text.storeNameKeys(stores);

function storeNamed(rows) {
  return rows.filter(
    (row) =>
      text.storeVendorKey(String(row.brand_key || ""), keys) ||
      text.isStoreName(String(row.label || ""), keys),
  );
}

// The stored snapshot, so the report can state what was invalidated.
const snap = await snapshots.getSnapshot(supabase, "brand_presence", "strict");

const defaultRows = plain.body.rows || [];
const report = {
  first_call: {
    status: plain.status,
    served_from: plain.body.served_from,
    ms: plain.ms,
    total: plain.body.total,
    group: plain.body.group,
    group_counts: plain.body.group_counts,
    page_size: defaultRows.length,
    store_named_rows: storeNamed(defaultRows).map((row) => row.label),
    exclusions: plain.body.store_brand_exclusions,
    brand_rule_version: plain.body.brand_rule_version,
  },
  second_call: {
    served_from: again.body.served_from,
    ms: again.ms,
    total: again.body.total,
  },
  snapshot_now: snap
    ? {
        schema_version: snap.payload?.schema_version,
        brand_rule_version: snap.payload?.brand_rule_version,
        total: snap.payload?.total,
        computed_at: snap.computed_at,
      }
    : null,
  no_competitor_group: {
    status: noCompetitor.status,
    total: noCompetitor.body.total,
    group_counts: noCompetitor.body.group_counts,
    store_named_rows: storeNamed(noCompetitor.body.rows || []).map((row) => row.label),
    labels: (noCompetitor.body.rows || []).slice(0, 12).map((row) => row.label),
  },
  all_group: {
    total: all.body.total,
    group_counts: all.body.group_counts,
    store_named_rows: storeNamed(all.body.rows || []).map((row) => row.label),
  },
  /** The first 20 rows of the default view, which is what the owner will see. */
  default_first_20: defaultRows.slice(0, 20).map((row, index) => ({
    rank: index + 1,
    label: row.label,
    competitor_stores: row.competitor_stores_carrying,
    stores: row.stores_carrying,
    offers: row.total_products,
    carried: row.carried,
  })),
};

serverModule.setServerSupabase(null);
console.log(JSON.stringify(report, null, 2));
