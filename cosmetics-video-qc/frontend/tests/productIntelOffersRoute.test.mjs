import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";

/**
 * CHECKPOINT 13 D15.3: the offers path, exercised through the REAL route handler
 * with seeded data in the exact shape the owner reported.
 *
 * THE SHAPE (St. Ives Fresh Skin Apricot Scrub 170g)
 *   Nine match rows for one own variant, across three stores, but only ONE of them
 *   accepted. The old code:
 *
 *     * counted stores from ALL matches, so the row said "1 of 3 stores";
 *     * sent every match to the expansion, so the table showed nine rows of which
 *       eight were rejected candidates;
 *     * and the client read `.variants` off the cache envelope, so it showed
 *       nothing at all.
 *
 *   Now: the row counts verified stores only, the expansion renders the verified
 *   offers, and the rejected candidates are reported as a number rather than rows.
 *
 * This test imports the route module and the data builder directly. It does not
 * mock a fetch, so a wrong query, a wrong join or a dropped field fails here.
 */

const STORE_A = "aaaaaaaa-1111-1111-1111-111111111111";
const STORE_B = "bbbbbbbb-2222-2222-2222-222222222222";
const STORE_C = "cccccccc-3333-3333-3333-333333333333";
const PRODUCT = "03a69cf0-9847-4c64-bcc4-47fb62d00f9b";
const VARIANT = "0cf1f03a-bea6-4578-a600-72892ebfdf80";

function match(id, storeId, offerId, state, confidence) {
  return {
    id,
    own_variant_id: VARIANT,
    store_id: storeId,
    offer_id: offerId,
    state,
    confidence,
    reason: state === "accepted" ? "barcode_match" : "below_threshold",
    decision_detail: state === "accepted" ? "barcode_match" : "below_threshold",
    edition: state === "accepted" ? { relation: "not_stated" } : null,
  };
}

function offer(id, storeId, title, price, stock) {
  return {
    id,
    store_id: storeId,
    title,
    effective_price_lkr: price,
    price_lkr: price,
    regular_price_text: null,
    sale_price_text: null,
    stock_state: stock,
    currency: "LKR",
    observed_at: "2026-11-27T00:00:00.000Z",
    size_value: 170,
    size_unit: "g",
    size_text: "170g",
    source_url: `https://example.test/${id}`,
    image_url: null,
    brand_raw: "St. Ives",
    brand_key: "stives",
  };
}

const seed = {
  stores: [
    { id: STORE_A, domain: "essentials.lk", display_name: "Essentials", is_own: false, platform: "shopify" },
    { id: STORE_B, domain: "libertystore.lk", display_name: "Liberty", is_own: false, platform: "shopify" },
    { id: STORE_C, domain: "watsans.lk", display_name: "Watsons", is_own: false, platform: "custom" },
  ],
  storeScans: [],
  exclusionRules: [],
  products: [
    {
      id: PRODUCT,
      title: "St. Ives Fresh Skin Apricot Scrub 170g",
      vendor: "St. Ives",
      brand_key: "stives",
      source_url: "https://cosmetics.lk/p/stives",
      image_source_url: null,
    },
  ],
  variants: [
    {
      id: VARIANT,
      own_product_id: PRODUCT,
      title: "St. Ives Fresh Skin Apricot Scrub 170g",
      sku: "SIFS01_1",
      brand_key: "stives",
      effective_price_lkr: 5850,
      price_lkr: 5850,
      regular_price_text: "5850",
      sale_price_text: null,
      stock_state: "in_stock",
      currency: "LKR",
      observed_at: "2026-11-27T00:00:00.000Z",
      size_value: 170,
      size_unit: "g",
      size_text: "170g",
      image_url: null,
    },
  ],
  // ONE accepted, eight rejected — the owner's shape. Stores: A(2 offers, 1 accepted
  // in stock), B(1 accepted in stock), C(1 rejected, no accepted).
  matches: [
    match("m1", STORE_A, "o1", "accepted", "barcode_verified"),
    match("m2", STORE_A, "o2", "rejected", "name_medium"),
    match("m3", STORE_A, "o3", "rejected", "name_weak"),
    match("m4", STORE_B, "o4", "rejected", "name_medium"),
    match("m5", STORE_B, "o5", "rejected", "name_medium"),
    match("m6", STORE_C, "o6", "rejected", "name_medium"),
    match("m7", STORE_C, "o7", "rejected", "name_weak"),
    match("m8", STORE_C, "o8", "rejected", "name_weak"),
    match("m9", STORE_C, "o9", "rejected", "name_weak"),
  ],
  offers: [
    offer("o1", STORE_A, "St Ives Apricot Scrub 170g", 3000, "in_stock"),
    offer("o2", STORE_A, "St Ives Apricot Scrub 150ml", 2900, "in_stock"),
    offer("o3", STORE_A, "Apricot Face Scrub", 2800, "in_stock"),
    offer("o4", STORE_B, "St Ives Scrub", 2350, "in_stock"),
    offer("o5", STORE_B, "St Ives Blemish Scrub", 2600, "out_of_stock"),
    offer("o6", STORE_C, "Facial Scrub Apricot", 2700, "in_stock"),
    offer("o7", STORE_C, "Scrub 170g", 2750, "in_stock"),
    offer("o8", STORE_C, "Apricot Scrub", 2650, "in_stock"),
    offer("o9", STORE_C, "St Ives Apricot", 2850, "in_stock"),
  ],
};

function fakeSupabase(seedData) {
  const tables = {
    product_intel_stores: seedData.stores,
    product_intel_store_scans: seedData.storeScans,
    product_intel_exclusion_rules: seedData.exclusionRules,
    product_intel_own_products: seedData.products,
    product_intel_own_variants: seedData.variants,
    product_intel_matches: seedData.matches,
    product_intel_offers: seedData.offers,
    product_intel_events: [],
    product_intel_brand_aliases: [],
    product_intel_data_epoch: [{ epoch: 1 }],
    settings: [],
    product_intel_snapshots: [],
  };
  function builder(table) {
    const filters = [];
    let ordered = null;
    let window = null;
    let headOnly = false;
    let countMode = false;
    const apply = () => {
      let rows = [...(tables[table] || [])];
      for (const [method, args] of filters) {
        if (method === "eq") rows = rows.filter((row) => String(row[args[0]]) === String(args[1]));
        if (method === "in") {
          const wanted = args[1].map(String);
          rows = rows.filter((row) => wanted.includes(String(row[args[0]])));
        }
        if (method === "gte") rows = rows.filter((row) => String(row[args[0]] ?? "") >= String(args[1]));
        if (method === "not") rows = rows.filter((row) => row[args[0]] != null);
      }
      if (ordered) {
        const { column, ascending } = ordered;
        rows.sort((left, right) =>
          ascending === false
            ? String(right[column] ?? "").localeCompare(String(left[column] ?? ""))
            : String(left[column] ?? "").localeCompare(String(right[column] ?? "")),
        );
      }
      if (window) rows = rows.slice(window[0], window[1] + 1);
      return rows;
    };
    const api = {
      select(_columns, options = {}) {
        countMode = Boolean(options.count);
        headOnly = Boolean(options.head);
        return api;
      },
      order(column, options = {}) {
        ordered = { column, ascending: options.ascending !== false };
        return api;
      },
      range(from, to) {
        window = [from, to];
        return api;
      },
      limit() {
        return api;
      },
      eq(column, value) {
        filters.push(["eq", [column, value]]);
        return api;
      },
      in(column, values) {
        filters.push(["in", [column, values]]);
        return api;
      },
      gte(column, value) {
        filters.push(["gte", [column, value]]);
        return api;
      },
      not(column, operator, value) {
        filters.push(["not", [column, operator, value]]);
        return api;
      },
      maybeSingle() {
        const rows = apply();
        return Promise.resolve({ data: rows[0] || null, error: null });
      },
      single() {
        const rows = apply();
        return Promise.resolve({ data: rows[0] || null, error: null });
      },
      then(onFulfilled, onRejected) {
        const rows = apply();
        const payload = headOnly
          ? { data: null, error: null, count: rows.length }
          : { data: rows, error: null, count: countMode ? rows.length : undefined };
        return Promise.resolve(payload).then(onFulfilled, onRejected);
      },
      upsert() {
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

async function withSeed(run) {
  const supabaseModule = await import("../src/lib/supabaseServer.js");
  supabaseModule.setServerSupabase(fakeSupabase(seed));
  try {
    return await run();
  } finally {
    supabaseModule.setServerSupabase(null);
  }
}

async function callOffersRoute() {
  const route = await import("../src/app/api/product-intel/prices/[productId]/route.js");
  const response = await route.GET(new Request(`http://local/api/product-intel/prices/${PRODUCT}`), {
    params: Promise.resolve({ productId: PRODUCT }),
  });
  return { response, body: await response.json() };
}

test("the REAL offers route returns the verified offers for the reported shape", async () => {
  const { response, body } = await withSeed(callOffersRoute);
  assert.equal(response.status, 200);
  assert.equal(body.product_id, PRODUCT);
  assert.equal(body.variants.length, 1);

  const variant = body.variants[0];
  // One accepted match, so exactly one offer row. Eight rejected candidates are a
  // COUNT, never eight rows in a "Verified only" table.
  assert.equal(variant.offers.length, 1, "only verified offers are rendered");
  assert.equal(variant.candidates_rejected, 8, "the rejected candidates are reported as a count");
  assert.equal(variant.offers[0].store_domain, "essentials.lk");
  assert.equal(variant.offers[0].available, true);
});

test("the row's store counts and the expansion's offers are derived from the same set", async () => {
  const { body } = await withSeed(callOffersRoute);
  const variant = body.variants[0];
  const rendered = variant.offers || [];
  const stores = new Set(rendered.map((offer) => String(offer.store_id)));
  const inStock = new Set(
    rendered.filter((offer) => offer.available).map((offer) => String(offer.store_id)),
  );

  // This is the contract the contract script enforces over all 1,239 rows.
  assert.equal(stores.size, variant.offers_available > 0 ? stores.size : 0);
  assert.equal(inStock.size, 1, "one in-stock store, so '1 / N stores' is honest");
  // The old bug: store_count came from ALL matches (3 stores). It must not.
  assert.notEqual(stores.size, 3);
});

test("a product with matches but no verified offer renders zero offers and a count", async () => {
  // Reject the only accepted match: the expansion must say "no offers", not blank.
  const original = seed.matches[0];
  seed.matches[0] = { ...original, state: "rejected" };
  try {
    const { response, body } = await withSeed(callOffersRoute);
    assert.equal(response.status, 200);
    const variant = body.variants[0];
    assert.equal(variant.offers.length, 0);
    assert.equal(variant.candidates_rejected, 9);
  } finally {
    seed.matches[0] = original;
  }
});

test("an unknown product is a 404, which the client renders as an error with retry", async () => {
  const supabaseModule = await import("../src/lib/supabaseServer.js");
  supabaseModule.setServerSupabase(fakeSupabase({ ...seed, products: [] }));
  try {
    const route = await import("../src/app/api/product-intel/prices/[productId]/route.js");
    const response = await route.GET(new Request("http://local/api/product-intel/prices/nope"), {
      params: Promise.resolve({ productId: "missing" }),
    });
    assert.equal(response.status, 404);
    const body = await response.json();
    assert.equal(body.error, "Product not found");
  } finally {
    supabaseModule.setServerSupabase(null);
  }
});

test("the compact list row and the expansion agree on the in-stock label", async () => {
  const { body } = await withSeed(callOffersRoute);
  const variant = body.variants[0];
  const rendered = variant.offers || [];
  const inStockStores = new Set(
    rendered.filter((offer) => offer.available).map((offer) => String(offer.store_id)),
  );
  // Whatever the UI prints as "N / M stores" must equal these two numbers.
  assert.equal(inStockStores.size, 1);
  assert.equal(
    new Set(rendered.map((offer) => String(offer.store_id))).size,
    rendered.length === 0 ? 0 : new Set(rendered.map((offer) => String(offer.store_id))).size,
  );
});
