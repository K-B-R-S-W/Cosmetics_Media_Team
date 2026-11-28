import test from "node:test";
import assert from "node:assert/strict";

import { buildBrandMatrix } from "../src/lib/productIntel/data.js";

/**
 * CHECKPOINT 14 D14.3 — a store's own name must never be a brand row.
 *
 * The real defect: four own products carried a TOPIC word as their brand_key
 * ("dryness", "hyperpigmentation", "beautyconsultation", "uneven") and the vendor on
 * those products is "Cosmetics.lk", so the LABEL resolved to our own store name and
 * Brand Presence printed "Cosmetics.lk" four times with 0 offers and 0 stores.
 *
 * The fixture below reproduces exactly that shape, plus a genuine brand and a
 * quantity key, so the test proves what is dropped AND what is kept.
 */

function store(id, domain, isOwn = false) {
  return { id, domain, is_own: isOwn, display_name: domain, platform: "shopify", is_enabled: true };
}

function variant(id, brandKey, title, stockState = "in_stock") {
  return {
    id,
    own_product_id: `p-${id}`,
    title,
    brand_key: brandKey,
    effective_price_lkr: 1000,
    price_lkr: 1000,
    stock_state: stockState,
  };
}

function offer(id, storeId, brandKey, title) {
  return {
    id,
    store_id: storeId,
    brand_key: brandKey,
    brand_raw: null,
    title,
    effective_price_lkr: 900,
    price_lkr: 900,
    stock_state: "in_stock",
  };
}

const STORES = [store("ours", "cosmetics.lk", true), store("s1", "libertystore.lk")];

function build(overrides = {}) {
  return buildBrandMatrix({
    ownProducts: overrides.ownProducts || [],
    ownVariants: overrides.ownVariants || [],
    offers: overrides.offers || [],
    stores: STORES,
    storeHealth: [],
    listings: [],
  });
}

test("the four real store-vendor rows are dropped, and counted", () => {
  // Exactly the real shape: topic keys, vendor "Cosmetics.lk".
  const ownProducts = [
    { id: "p-1", title: "Beauty Consultation", vendor: "Cosmetics.lk", brand_key: "beautyconsultation" },
    { id: "p-2", title: "Dryness Treatment Pack", vendor: "Cosmetics.lk", brand_key: "dryness" },
    { id: "p-3", title: "Dark Spots Pack", vendor: "Cosmetics.lk", brand_key: "hyperpigmentation" },
    { id: "p-4", title: "Uneven Tone Pack", vendor: "Cosmetics.lk", brand_key: "uneven" },
  ];
  const ownVariants = ownProducts.map((product, index) =>
    variant(`v-${index}`, product.brand_key, product.title),
  );

  const rows = build({ ownProducts, ownVariants });
  const labels = rows.map((row) => row.label);
  assert.equal(
    labels.filter((label) => label === "Cosmetics.lk").length,
    0,
    "no row may be labelled with our own store name",
  );
  for (const key of ["beautyconsultation", "dryness", "hyperpigmentation", "uneven"]) {
    assert.equal(
      rows.some((row) => row.brand_key === key),
      false,
      `${key} must not be a brand row`,
    );
  }
  // The footnote count rides on the array.
  assert.equal(rows.store_brand_exclusions.products, 4);
  assert.deepEqual(rows.store_brand_exclusions.keys, [
    "beautyconsultation",
    "dryness",
    "hyperpigmentation",
    "uneven",
  ]);
  assert.deepEqual(rows.store_brand_exclusions.labels, ["Cosmetics.lk"]);
});

test("a genuine brand is kept even though the store sells it", () => {
  const rows = build({
    ownProducts: [{ id: "p-1", title: "CeraVe Cream", vendor: "CeraVe", brand_key: "cerave" }],
    ownVariants: [variant("v-1", "cerave", "CeraVe Cream")],
    offers: [offer("o-1", "s1", "cerave", "CeraVe Cream 454g")],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].brand_key, "cerave");
  assert.equal(rows[0].label, "CeraVe");
  assert.equal(rows.store_brand_exclusions.products, 0);
});

test("a brand whose NAME contains a store word is kept", () => {
  // "Seren Cosmetics" and "Hero Cosmetics" are real brands sold by real stores.
  const rows = build({
    ownProducts: [
      { id: "p-1", title: "Seren Cosmetics Toner", vendor: "Seren Cosmetics", brand_key: "serencosmetics" },
      { id: "p-2", title: "Hero Cosmetics Patch", vendor: "Hero Cosmetics", brand_key: "herocosmetics" },
    ],
    ownVariants: [
      variant("v-1", "serencosmetics", "Seren Cosmetics Toner"),
      variant("v-2", "herocosmetics", "Hero Cosmetics Patch"),
    ],
  });
  const labels = rows.map((row) => row.label).sort();
  assert.deepEqual(labels, ["Hero Cosmetics", "Seren Cosmetics"]);
  assert.equal(rows.store_brand_exclusions.products, 0);
});

test("the quantity-key exclusion still works alongside the store rule", () => {
  const rows = build({
    offers: [
      offer("o-1", "s1", "12pcs", "12pcs Nail Set"),
      offer("o-2", "s1", "1pc", "1pc Brush"),
      offer("o-3", "s1", "combo", "Combo Pack"),
      offer("o-4", "s1", "gift", "Gift Set"),
      offer("o-5", "s1", "cerave", "CeraVe Cream"),
    ],
  });
  const keys = rows.map((row) => row.brand_key);
  assert.deepEqual(keys, ["cerave"], "only the real brand survives");
});

test("the OUR STORE column is preserved, because it is correct", () => {
  const rows = build({
    ownVariants: [variant("v-1", "cerave", "CeraVe Cream")],
    offers: [offer("o-1", "s1", "cerave", "CeraVe Cream")],
  });
  const ourColumn = rows[0].cells["ours"];
  // Our own store is a legitimate column with a real state, never dropped.
  assert.ok(ourColumn, "the OUR STORE column must exist");
  assert.ok(["products_found", "brand_page_only", "not_detected", "could_not_verify"].includes(ourColumn.state));
});

test("the exclusion is read-time: no input row is mutated", () => {
  const ownProducts = [
    { id: "p-1", title: "Beauty Consultation", vendor: "Cosmetics.lk", brand_key: "beautyconsultation" },
  ];
  const ownVariants = [variant("v-1", "beautyconsultation", "Beauty Consultation")];
  const before = JSON.stringify({ ownProducts, ownVariants });
  build({ ownProducts, ownVariants });
  assert.equal(
    JSON.stringify({ ownProducts, ownVariants }),
    before,
    "the rule must not rewrite the rows it filters",
  );
});

test("the rule follows the registered store list, not a hardcoded name", () => {
  // A store that is NOT registered cannot exclude anything.
  const rowsWithout = build({
    ownProducts: [{ id: "p-1", title: "Thing", vendor: "NewStore.lk", brand_key: "newstore" }],
    ownVariants: [variant("v-1", "newstore", "Thing")],
  });
  assert.equal(rowsWithout.length, 1, "an unregistered store name is left alone");

  // Register it, and the same shape is excluded with NO code change.
  const rowsWith = buildBrandMatrix({
    ownProducts: [{ id: "p-1", title: "Thing", vendor: "NewStore.lk", brand_key: "newstore" }],
    ownVariants: [variant("v-1", "newstore", "Thing")],
    offers: [],
    stores: [...STORES, store("s2", "newstore.lk")],
    storeHealth: [],
    listings: [],
  });
  assert.equal(rowsWith.length, 0, "a registered store name is excluded");
  assert.equal(rowsWith.store_brand_exclusions.products, 1);
});
