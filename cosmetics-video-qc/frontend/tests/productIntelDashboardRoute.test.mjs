import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// The route imports `next/server` and the "@/..." alias, which a bare node ESM
// process cannot resolve. The same loader the other route tests use provides the
// `@/` alias and a NextResponse stand-in, so the REAL handler module runs here.
register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";

/**
 * CHECKPOINT 13 D15.1c: the REAL dashboard route handler must answer with real
 * section data even when the snapshot cache REJECTS the kind, exactly the way
 * migration 040's CHECK does.
 *
 * WHY THIS TEST SHAPE
 *   The old Dashboard tests all called page.route() and mocked the endpoint, so
 *   the route module never ran and the 23514 CHECK violation was never seen. This
 *   test imports the route module itself and hands it a fake Supabase whose
 *   snapshot table raises the same 23514 error on upsert and returns [] on read.
 *   No request is mocked: the handler under test is the real one.
 */

const KIND_CHECK = /^23514$/;
const ALLOWED_KINDS = new Set(["overview", "brand_presence"]);

/**
 * A fake Supabase that behaves like the real schema for the calls this route
 * makes:
 *   product_intel_snapshots        enforces 040's kind CHECK on write
 *   product_intel_store_scans      one finished scan
 *   product_intel_matches          matching select/order/limit chain
 *   ... plus the rest of buildStoreHealth's inputs.
 */
function fakeSupabase({ checksKinds = true } = {}) {
  const now = new Date().toISOString();
  const stores = [
    {
      id: "11111111-1111-1111-1111-111111111111",
      domain: "alpha.lk",
      display_name: "Alpha",
      is_own: false,
      is_enabled: true,
      platform: "shopify",
    },
    {
      id: "22222222-2222-2222-2222-222222222222",
      domain: "cosmetics.lk",
      display_name: "Ours",
      is_own: true,
      is_enabled: true,
      platform: "custom",
    },
  ];
  const storeScans = [
    {
      id: "scan-1",
      scan_id: "run-1",
      store_id: "11111111-1111-1111-1111-111111111111",
      status: "complete",
      scope: "full_catalogue",
      started_at: now,
      finished_at: now,
      records_read: 10,
      expected_records: 10,
      price_parse_rate: 100,
      duration_sec: 5,
      request_count: 6,
      cost_usd: 0,
      errors: [],
      updated_at: now,
      created_at: now,
    },
  ];
  const ownProducts = [
    { id: "p1", title: "CeraVe Moisturising Cream 454g", brand_key: "cerave", vendor: "CeraVe" },
    { id: "p2", title: "Neutrogena Hydro Boost 50ml", brand_key: "neutrogena", vendor: "Neutrogena" },
  ];
  const ownVariants = [
    {
      id: "v1",
      own_product_id: "p1",
      title: "CeraVe Moisturising Cream 454g",
      brand_key: "cerave",
      effective_price_lkr: 1000,
      price_lkr: 1000,
      stock_state: "in_stock",
      size_value: 454,
      size_unit: "g",
      size_text: "454g",
    },
    {
      id: "v2",
      own_product_id: "p2",
      title: "Neutrogena Hydro Boost 50ml",
      brand_key: "neutrogena",
      effective_price_lkr: 2000,
      price_lkr: 2000,
      stock_state: "in_stock",
      size_value: 50,
      size_unit: "ml",
      size_text: "50ml",
    },
  ];
  const matches = [
    {
      id: "m1",
      own_variant_id: "v1",
      store_id: "11111111-1111-1111-1111-111111111111",
      offer_id: "o1",
      confidence: "barcode_verified",
      state: "accepted",
      edition: null,
    },
    {
      id: "m2",
      own_variant_id: "v2",
      store_id: "11111111-1111-1111-1111-111111111111",
      offer_id: "o2",
      confidence: "confirmed",
      state: "accepted",
      edition: null,
    },
  ];
  const offers = [
    {
      id: "o1",
      store_id: "11111111-1111-1111-1111-111111111111",
      title: "CeraVe Moisturising Cream 454g",
      effective_price_lkr: 800,
      price_lkr: 800,
      stock_state: "in_stock",
      currency: "LKR",
      observed_at: now,
      size_value: 454,
      size_unit: "g",
    },
    {
      id: "o2",
      store_id: "11111111-1111-1111-1111-111111111111",
      title: "Neutrogena Hydro Boost 50ml",
      effective_price_lkr: 2400,
      price_lkr: 2400,
      stock_state: "in_stock",
      currency: "LKR",
      observed_at: now,
      size_value: 50,
      size_unit: "ml",
    },
  ];

  // The store chart hides a store below five verified pairs, so the fixture must
  // carry five pairs at one store or the "price gap by store" block is (correctly)
  // empty and this test would prove nothing about it.
  for (let index = 3; index <= 7; index += 1) {
    const id = `v${index}`;
    ownVariants.push({
      id,
      own_product_id: "p1",
      title: `CeraVe Filler Product ${index}`,
      brand_key: "cerave",
      effective_price_lkr: 1000,
      price_lkr: 1000,
      stock_state: "in_stock",
      size_value: 100,
      size_unit: "ml",
      size_text: "100ml",
    });
    matches.push({
      id: `m${index}`,
      own_variant_id: id,
      store_id: "11111111-1111-1111-1111-111111111111",
      offer_id: `o${index}`,
      confidence: "confirmed",
      state: "accepted",
      edition: null,
    });
    offers.push({
      id: `o${index}`,
      store_id: "11111111-1111-1111-1111-111111111111",
      title: `CeraVe Filler Product ${index}`,
      effective_price_lkr: 900,
      price_lkr: 900,
      stock_state: "in_stock",
      currency: "LKR",
      observed_at: now,
      size_value: 100,
      size_unit: "ml",
    });
  }
  const events = [
    {
      id: "e1",
      store_id: "11111111-1111-1111-1111-111111111111",
      offer_id: "o1",
      event_type: "price_decrease",
      observed_at: now,
      created_at: now,
    },
  ];

  const tables = {
    product_intel_stores: stores,
    product_intel_store_scans: storeScans,
    product_intel_own_products: ownProducts,
    product_intel_own_variants: ownVariants,
    product_intel_matches: matches,
    product_intel_offers: offers,
    product_intel_events: events,
    product_intel_exclusion_rules: [],
    product_intel_brand_aliases: [],
    product_intel_data_epoch: [{ epoch: 1 }],
    settings: [],
    product_intel_snapshots: [],
  };

  function builder(table) {
    const state = { filters: [], selectCount: false };
    const resolve = () => {
      let rows = [...(tables[table] || [])];
      for (const [method, args] of state.filters) {
        if (method === "eq") rows = rows.filter((row) => String(row[args[0]]) === String(args[1]));
        if (method === "in") rows = rows.filter((row) => args[1].map(String).includes(String(row[args[0]])));
        if (method === "not") rows = rows.filter((row) => row[args[0]] != null);
      }
      return { data: rows, error: null, count: rows.length };
    };
    const api = {
      select(_columns, options = {}) {
        state.selectCount = Boolean(options?.count);
        return api;
      },
      order() {
        return api;
      },
      limit() {
        return api;
      },
      range() {
        return api;
      },
      eq(column, value) {
        state.filters.push(["eq", [column, value]]);
        return api;
      },
      in(column, values) {
        state.filters.push(["in", [column, values]]);
        return api;
      },
      not(column, operator, value) {
        state.filters.push(["not", [column, operator, value]]);
        return api;
      },
      maybeSingle() {
        return Promise.resolve(resolve());
      },
      single() {
        return Promise.resolve(resolve());
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve(resolve()).then(onFulfilled, onRejected);
      },
      upsert(row) {
        if (table === "product_intel_snapshots" && checksKinds && !ALLOWED_KINDS.has(row.kind)) {
          return Promise.resolve({
            data: null,
            error: {
              code: "23514",
              message:
                'new row for relation "product_intel_snapshots" violates check constraint ' +
                '"product_intel_snapshots_kind_check"',
            },
          });
        }
        return Promise.resolve({ data: null, error: null });
      },
      insert() {
        return Promise.resolve({ data: null, error: null });
      },
    };
    return api;
  }

  return { from: (table) => builder(table) };
}

/** Install the fake as the route's server client, then restore. */
async function withFakeSupabase(fake, run) {
  const supabaseModule = await import("../src/lib/supabaseServer.js");
  supabaseModule.setServerSupabase(fake);
  try {
    return await run();
  } finally {
    supabaseModule.setServerSupabase(null);
  }
}

async function callRoute() {
  const route = await import("../src/app/api/product-intel/dashboard/route.js");
  const response = await route.GET();
  const body = await response.json();
  return { response, body };
}

test("the real Dashboard route answers available:true when the snapshot kind is REJECTED by the 040 CHECK", async () => {
  const { response, body } = await withFakeSupabase(fakeSupabase({ checksKinds: true }), callRoute);

  assert.equal(response.status, 200, "a cache failure must still be a 200");
  assert.equal(body.available, true, `expected real data, got ${JSON.stringify(body).slice(0, 300)}`);
  assert.equal(body.served_from, "computed", "the answer must come from the live compute");
  // The four blocks must carry real content, not placeholders.
  assert.ok(Array.isArray(body.biggest_gaps) && body.biggest_gaps.length > 0, "biggest gaps");
  assert.ok(Array.isArray(body.latest_changes) && body.latest_changes.length > 0, "latest changes");
  assert.ok(Array.isArray(body.brands) && body.brands.length > 0, "brand ranking");
  assert.ok(Array.isArray(body.store_gaps) && body.store_gaps.length > 0, "store gaps");
  assert.equal(body.counts.accepted_matches, 7);
  assert.ok(body.as_of, "as of must be a real Sri Lanka time, not null");
});

test("the same route works when the CHECK is widened (migration 049 applied)", async () => {
  const fake = fakeSupabase({ checksKinds: false });
  const { body } = await withFakeSupabase(fake, callRoute);
  assert.equal(body.available, true);
  // First call computes; the write succeeds on this fake, so a second call is a
  // snapshot hit. Either source is acceptable, but it must never be unavailable.
  assert.ok(["computed", "snapshot"].includes(body.served_from));
});

test("a snapshot READ that throws is survived: the compute still answers", async () => {
  const fake = fakeSupabase({ checksKinds: true });
  const brokenRead = {
    from(table) {
      if (table === "product_intel_snapshots") {
        const api = {
          select() {
            return api;
          },
          eq() {
            return api;
          },
          limit() {
            throw new Error("connection reset by peer");
          },
        };
        return api;
      }
      return fake.from(table);
    },
  };
  const { response, body } = await withFakeSupabase(brokenRead, callRoute);
  assert.equal(response.status, 200);
  assert.equal(body.available, true);
});

test("the kind the route writes is the kind migration 049 allows", async () => {
  const fake = fakeSupabase({ checksKinds: true });
  const written = [];
  const spy = {
    from(table) {
      const api = fake.from(table);
      if (table === "product_intel_snapshots") {
        const upsert = api.upsert.bind(api);
        api.upsert = (row, options) => {
          written.push(row.kind);
          return upsert(row, options);
        };
      }
      return api;
    },
  };
  await withFakeSupabase(spy, callRoute);
  assert.ok(written.includes("dashboard_section"), `kinds written: ${written.join(", ")}`);
});
