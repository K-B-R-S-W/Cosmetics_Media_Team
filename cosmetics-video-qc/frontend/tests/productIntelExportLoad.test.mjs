import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";

import { loadExportData, orderedStores } from "../src/lib/productIntel/exportLoad.js";
import { buildWorkbookBuffer } from "../src/lib/productIntel/exportWorkbook.js";

/**
 * The whole read-and-build path of the export, against a fake database client.
 * The client only has `select`-style methods, so a write anywhere in the path would
 * throw: the export is read-only by construction, and this test proves it.
 */

const NOW = Date.parse("2026-12-19T06:00:00Z");
const day = (n) => new Date(NOW - n * 86400000).toISOString();

function fakeSupabase(tables) {
  const reads = [];
  return {
    reads,
    from(table) {
      reads.push(table);
      let rows = [...(tables[table] || [])];
      let head = false;
      let range = null;
      const builder = {
        select(_columns, options = {}) {
          head = Boolean(options.head);
          return builder;
        },
        in(column, values) {
          const set = new Set(values.map(String));
          rows = rows.filter((row) => set.has(String(row[column])));
          return builder;
        },
        eq(column, value) {
          rows = rows.filter((row) => row[column] === value);
          return builder;
        },
        gte(column, value) {
          rows = rows.filter((row) => String(row[column]) >= String(value));
          return builder;
        },
        not(column, operator, value) {
          if (operator === "is" && value === null) rows = rows.filter((row) => row[column] !== null && row[column] !== undefined);
          return builder;
        },
        order(column, { ascending = true } = {}) {
          rows.sort((a, b) => (String(a[column]) < String(b[column]) ? -1 : 1) * (ascending ? 1 : -1));
          return builder;
        },
        range(from, to) {
          range = [from, to];
          return builder;
        },
        limit() {
          return builder;
        },
        then(resolve, reject) {
          const out = head
            ? { data: null, error: null, count: rows.length }
            : { data: range ? rows.slice(range[0], range[1] + 1) : rows, error: null };
          return Promise.resolve(out).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

const stores = [
  { id: "s2", domain: "zeta.lk", is_own: false, is_enabled: true, brand_source: "vendor" },
  { id: "s0", domain: "ours.lk", is_own: true, is_enabled: true, brand_source: "vendor" },
  { id: "s1", domain: "alpha.lk", is_own: false, is_enabled: true, brand_source: "vendor" },
  { id: "s9", domain: "switchedoff.lk", is_own: false, is_enabled: false, brand_source: "vendor" },
];
const scan = (id, store, status = "complete") => ({ id, scan_id: "x", store_id: store, status, scope: "full_catalogue", finished_at: day(1) });
const tables = {
  product_intel_stores: stores,
  product_intel_store_scans: [scan("a", "s0"), scan("b", "s1"), scan("c", "s2"), scan("d", "s9")],
  product_intel_own_products: [{ id: "p1", title: "CeraVe Cleanser 473ml", brand_key: "cerave", vendor: "CeraVe" }],
  product_intel_own_variants: [
    { id: "v1", own_product_id: "p1", sku: "CER01", title: "CeraVe Cleanser 473ml", brand_key: "cerave", size_value: 473, size_unit: "ml", effective_price_lkr: 15950, price_lkr: 15950, stock_state: "in_stock", currency: "LKR" },
  ],
  product_intel_matches: [
    { id: "m1", own_variant_id: "v1", store_id: "s1", offer_id: "o1", state: "accepted", confidence: "barcode_verified", edition: { relation: "same" } },
    { id: "m2", own_variant_id: "v1", store_id: "s2", offer_id: "o2", state: "accepted", confidence: "confirmed", edition: { relation: "same" } },
    { id: "m3", own_variant_id: "v1", store_id: "s9", offer_id: "o3", state: "accepted", confidence: "confirmed", edition: { relation: "same" } },
  ],
  product_intel_offers: [
    { id: "o1", store_id: "s1", title: "CeraVe Cleanser 473ml", brand_key: "cerave", size_value: 473, size_unit: "ml", effective_price_lkr: 14000, price_lkr: 14000, stock_state: "in_stock", currency: "LKR", source_url: "https://alpha.lk/1", observed_at: day(1) },
    { id: "o2", store_id: "s2", title: "CeraVe Cleanser 473ml", brand_key: "cerave", size_value: 473, size_unit: "ml", effective_price_lkr: 16500, price_lkr: 16500, stock_state: "in_stock", currency: "LKR", source_url: "https://zeta.lk/2", observed_at: day(1) },
    { id: "o3", store_id: "s9", title: "CeraVe Cleanser 473ml", brand_key: "cerave", size_value: 473, size_unit: "ml", effective_price_lkr: 10000, price_lkr: 10000, stock_state: "in_stock", currency: "LKR", source_url: "https://switchedoff.lk/3", observed_at: day(1) },
    { id: "o4", store_id: "s1", title: "Solgar Vitamin C", brand_key: "solgar", effective_price_lkr: 5000, price_lkr: 5000, stock_state: "in_stock", currency: "LKR", source_url: "https://alpha.lk/4", observed_at: day(1) },
  ],
  product_intel_events: [
    { id: "e1", store_id: "s1", offer_id: "o1", event_type: "price_decrease", observed_at: day(3), previous_value: { price: 14500 }, current_value: { price: 14000 }, change_lkr: -500, change_pct: -3.4 },
    { id: "e2", store_id: "s1", offer_id: "o1", event_type: "price_increase", observed_at: day(50), previous_value: { price: 13000 }, current_value: { price: 14500 }, change_lkr: 1500, change_pct: 11.5 },
    { id: "e3", store_id: "s1", offer_id: "o4", event_type: "price_decrease", observed_at: day(2), previous_value: { price: 5500 }, current_value: { price: 5000 }, change_lkr: -500, change_pct: -9.1 },
    { id: "e4", store_id: "s9", offer_id: "o3", event_type: "price_decrease", observed_at: day(2), previous_value: { price: 11000 }, current_value: { price: 10000 }, change_lkr: -1000, change_pct: -9.1 },
  ],
  product_intel_exclusion_rules: [],
  product_intel_brand_listings: [],
};

test("stores are ordered own first, then competitors by domain", () => {
  assert.deepEqual(orderedStores(stores).map((store) => store.domain), ["ours.lk", "alpha.lk", "switchedoff.lk", "zeta.lk"]);
});

test("the export reads and builds all three sheets from the database", async () => {
  const supabase = fakeSupabase(tables);
  const data = await loadExportData(supabase, NOW);

  // Price Comparison numbers: 2 counted competitors, the switched-off store never counts.
  assert.equal(data.comparison.length, 2);
  assert.deepEqual(data.comparison.map((row) => row.store).sort(), ["alpha.lk", "zeta.lk"]);
  const alpha = data.comparison.find((row) => row.store === "alpha.lk");
  assert.equal(alpha.gapLkr, -1950);
  assert.equal(alpha.move, "Price decrease");
  assert.equal(alpha.moves30, 1, "the 50-day-old event is excluded by the database filter");

  // Price Changes: matched only, in window, counting stores only.
  assert.equal(data.changes.length, 1);
  assert.equal(data.changes[0].store, "alpha.lk");

  // Brand Presence: columns are competitors that count, in domain order.
  assert.deepEqual(data.brandPresence.competitors.map((store) => store.domain), ["alpha.lk", "zeta.lk"]);
  const cerave = data.brandPresence.rows.find((row) => row.brand.toLowerCase() === "cerave");
  assert.equal(cerave.weCarry, "Yes");
  const solgar = data.brandPresence.rows.find((row) => row.brand.toLowerCase().includes("solgar"));
  assert.equal(solgar.weCarry, "No");
  assert.equal(solgar.competitorsCarrying, 1);

  assert.deepEqual(data.meta.counts, { brands: data.brandPresence.rows.length, comparison: 2, changes: 1 });
  // It only ever read tables.
  assert.ok(supabase.reads.length > 5);
  assert.ok(supabase.reads.every((table) => table.startsWith("product_intel_")));
});

test("the built workbook opens and matches the counts", async () => {
  const data = await loadExportData(fakeSupabase(tables), NOW);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await buildWorkbookBuffer(data, { brandName: "Supplement Vault" }));
  assert.equal(book.getWorksheet("Product vs Competitors").rowCount, 1 + data.comparison.length);
  assert.equal(book.getWorksheet("Price Changes").rowCount, 1 + data.changes.length);
  assert.equal(book.getWorksheet("Brand Presence").rowCount, 1 + data.brandPresence.rows.length);
});

test("a database error surfaces instead of producing a half-empty file", async () => {
  const broken = fakeSupabase(tables);
  const original = broken.from.bind(broken);
  broken.from = (table) => {
    const builder = original(table);
    if (table === "product_intel_events") {
      builder.then = (resolve, reject) => Promise.resolve({ data: null, error: new Error("statement timeout"), count: 1 }).then(resolve, reject);
    }
    return builder;
  };
  await assert.rejects(() => loadExportData(broken, NOW), /statement timeout/);
});

test("the workbook carries our priority, their status and the status events", async () => {
  const evidence = { edition: { relation: "same" } };
  const data = await loadExportData(
    fakeSupabase({
      ...tables,
      product_intel_matches: tables.product_intel_matches.map((match) => ({ ...match, edition: evidence.edition, evidence })),
      // Both counted competitors are out, one of them since six weeks ago.
      product_intel_own_variants: tables.product_intel_own_variants.map((row) => ({ ...row, observed_at: day(1) })),
      product_intel_offers: tables.product_intel_offers.map((offer) =>
        ["o1", "o2"].includes(offer.id)
          ? { ...offer, stock_state: "out_of_stock", out_of_stock_since: day(offer.id === "o1" ? 42 : 3) }
          : offer,
      ),
      product_intel_events: [
        ...tables.product_intel_events,
        { id: "e5", store_id: "s1", offer_id: "o1", event_type: "out_30_days", observed_at: day(1), previous_value: { price: 14000 }, current_value: { price: 14000 } },
      ],
    }),
    NOW,
  );
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await buildWorkbookBuffer(data, { brandName: "Supplement Vault" }));
  const table = (name) => {
    const sheet = book.getWorksheet(name);
    const headers = sheet.getRow(1).values.slice(1);
    const rows = [];
    for (let n = 2; n <= sheet.rowCount; n += 1) {
      rows.push(Object.fromEntries(headers.map((header, index) => [header, sheet.getRow(n).getCell(index + 1).value])));
    }
    return rows;
  };

  const comparison = table("Product vs Competitors");
  assert.deepEqual(comparison.map((row) => row.Priority), ["Opportunity", "Opportunity"]);
  assert.deepEqual(comparison.map((row) => row["Their status"]).sort(), ["Out 30+ days", "Out of stock"]);
  assert.ok(comparison.every((row) => row["Out or gone since"] instanceof Date));

  const changes = table("Price Changes");
  const event = changes.find((row) => row["What happened"] === "Out 30+ days");
  assert.equal(event["Their status now"], "Out 30+ days");
  assert.equal(event.Priority, "Opportunity");
  assert.ok(!event["Price before (LKR)"] && !event["Price after (LKR)"], "a status change moved no price");
});
