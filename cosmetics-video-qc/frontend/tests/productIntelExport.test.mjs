import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";

import {
  buildBrandMatrix,
  buildPriceRows,
  buildStoreHealth,
} from "../src/lib/productIntel/data.js";
import {
  NOT_VERIFIED,
  POSITION,
  buildExportData,
  colomboDate,
  eventsInWindow,
  offerPosition,
} from "../src/lib/productIntel/exportRows.js";
import { buildWorkbookBuffer, exportFileName } from "../src/lib/productIntel/exportWorkbook.js";
import { exportSummary, fileNameFrom, rowCountsFrom } from "../src/lib/productIntel/exportDownload.js";
import { pricePositionClass } from "../src/lib/productIntel/filters.js";

const NOW = Date.parse("2026-12-19T06:00:00Z");
const day = (n) => new Date(NOW - n * 24 * 60 * 60 * 1000).toISOString();

const stores = [
  { id: "s0", domain: "ours.lk", is_own: true, is_enabled: true, brand_source: "vendor" },
  { id: "s1", domain: "kikibeauty.lk", is_own: false, is_enabled: true, brand_source: "vendor" },
  { id: "s2", domain: "shopglobal.lk", is_own: false, is_enabled: true, brand_source: "vendor" },
  { id: "s3", domain: "halfscanned.lk", is_own: false, is_enabled: true, brand_source: "vendor" },
];
const storeScans = [
  { id: "a", scan_id: "x", store_id: "s0", status: "complete", scope: "full_catalogue", finished_at: day(1) },
  { id: "b", scan_id: "x", store_id: "s1", status: "complete", scope: "full_catalogue", finished_at: day(1) },
  { id: "c", scan_id: "x", store_id: "s2", status: "complete", scope: "full_catalogue", finished_at: day(1) },
  { id: "d", scan_id: "x", store_id: "s3", status: "partial", scope: "full_catalogue", finished_at: day(1) },
];
const storeHealth = buildStoreHealth(stores, storeScans);

const ownProducts = [
  { id: "p1", title: "CeraVe SA Smoothing Cleanser 473ml", brand_key: "cerave", vendor: "CeraVe" },
  { id: "p2", title: "Nivea Soft Cream 200ml", brand_key: "nivea", vendor: "Nivea" },
  { id: "p3", title: "Cetaphil Gentle Cleanser 250ml", brand_key: "cetaphil", vendor: "Cetaphil" },
];
const ownVariants = [
  { id: "v1", own_product_id: "p1", sku: "CER01", title: ownProducts[0].title, brand_key: "cerave", size_value: 473, size_unit: "ml", size_text: "473ml", effective_price_lkr: 15950, price_lkr: 15950, stock_state: "in_stock", currency: "LKR" },
  { id: "v2", own_product_id: "p2", sku: "NIV01", title: ownProducts[1].title, brand_key: "nivea", size_value: 200, size_unit: "ml", size_text: "200ml", effective_price_lkr: 1200, price_lkr: 1200, compare_at_lkr: 1500, sale_price_text: "1200", stock_state: "in_stock", currency: "LKR" },
  { id: "v3", own_product_id: "p3", sku: "_7", title: ownProducts[2].title, brand_key: "cetaphil", size_value: 250, size_unit: "ml", size_text: "250ml", effective_price_lkr: 4500, price_lkr: 4500, stock_state: "out_of_stock", currency: "LKR" },
];
const offer = (id, store, extra) => ({
  id,
  store_id: store,
  title: "Listing",
  brand_key: "cerave",
  size_value: 473,
  size_unit: "ml",
  effective_price_lkr: 14000,
  price_lkr: 14000,
  stock_state: "in_stock",
  currency: "LKR",
  source_url: `https://example.lk/${id}`,
  observed_at: day(1),
  ...extra,
});
const offers = [
  offer("o1", "s1", { title: "CeraVe SA Smoothing Cleanser 473 ml" }), // 12.2% cheaper
  offer("o2", "s2", { effective_price_lkr: 16500, price_lkr: 16500 }), // we are cheaper (+3.4%)
  offer("o3", "s3", { stock_state: "out_of_stock", effective_price_lkr: 15000, price_lkr: 15000 }), // sold out
  offer("o4", "s1", { brand_key: "nivea", size_value: 200, effective_price_lkr: 1200, price_lkr: 1200 }), // tie
  offer("o5", "s2", { brand_key: "nivea", size_value: 200, effective_price_lkr: 1100, price_lkr: 1100, removed_at: day(2) }),
  offer("o9", "s2", { brand_key: "othercorp", title: "Not ours", effective_price_lkr: 500, price_lkr: 500 }),
];
const match = (id, variant, offerId, store) => ({
  id,
  own_variant_id: variant,
  store_id: store,
  offer_id: offerId,
  state: "accepted",
  confidence: "barcode_verified",
  evidence: { edition: { relation: "same" } },
});
const matches = [
  match("m1", "v1", "o1", "s1"),
  match("m2", "v1", "o2", "s2"),
  match("m3", "v1", "o3", "s3"),
  match("m4", "v2", "o4", "s1"),
  match("m5", "v2", "o5", "s2"),
];

// Price moves, a stock move, one outside the window, one on an unmatched offer.
const events = [
  { id: "e1", store_id: "s1", offer_id: "o1", event_type: "price_decrease", observed_at: day(10), previous_value: { price: 15000 }, current_value: { price: 14500 }, change_lkr: -500, change_pct: -3.333 },
  { id: "e2", store_id: "s1", offer_id: "o1", event_type: "price_decrease", observed_at: day(3), previous_value: { price: 14500 }, current_value: { price: 14000 }, change_lkr: -500, change_pct: -3.448 },
  { id: "e3", store_id: "s3", offer_id: "o3", event_type: "sold_out", observed_at: day(2), previous_value: { stock: "in_stock", price: 15000 }, current_value: { stock: "out_of_stock", price: 15000 }, change_lkr: 0, change_pct: 0 },
  { id: "e4", store_id: "s1", offer_id: "o1", event_type: "price_increase", observed_at: day(45), previous_value: { price: 13000 }, current_value: { price: 15000 }, change_lkr: 2000, change_pct: 15.4 },
  { id: "e5", store_id: "s2", offer_id: "o9", event_type: "price_decrease", observed_at: day(1), previous_value: { price: 600 }, current_value: { price: 500 }, change_lkr: -100, change_pct: -16.7 },
  { id: "e6", store_id: "s2", offer_id: "o2", event_type: "discount_started", observed_at: day(1), previous_value: { price: 17500 }, current_value: { price: 16500 } },
];

function build() {
  const priceRows = buildPriceRows({ ownProducts, ownVariants, matches, offers, stores, storeHealth, trustMode: "strict" });
  const matrix = buildBrandMatrix({ ownProducts, ownVariants, offers, stores, storeHealth, listings: [] });
  return {
    priceRows,
    data: buildExportData({ priceRows, matrix, stores, storeHealth, ownProducts, ownVariants, events, now: NOW }),
  };
}

test("window keeps only the last 30 days, newest first", () => {
  const kept = eventsInWindow(events, NOW);
  assert.ok(!kept.some((event) => event.id === "e4"), "45 days ago is outside the window");
  assert.equal(kept.length, 5);
  const times = kept.map((event) => Date.parse(event.observed_at));
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
});

test("Product vs Competitors: one row per variant x store, plus a gap row", () => {
  const { data, priceRows } = build();
  const variants = priceRows.flatMap((row) => row.variants);
  const offerCount = variants.flatMap((variant) => variant.offers).length;
  const noOffer = variants.filter((variant) => !variant.offers.length).length;
  assert.equal(noOffer, 1, "Cetaphil has no verified offer");
  assert.equal(data.comparison.length, offerCount + noOffer);
  const gap = data.comparison.find((row) => row.product.includes("Cetaphil"));
  assert.equal(gap.position, POSITION.no_offer);
  assert.equal(gap.store, "");
  assert.equal(gap.theirPrice, null, "unknown stays null, never 0");
  assert.equal(gap.gapLkr, null);
  assert.equal(gap.sku, "", "an internal _7 key is not a SKU");
});

test("positions follow the same +/-2% rule as the chips", () => {
  const { data, priceRows } = build();
  const find = (store, productPart) =>
    data.comparison.find((row) => row.store === store && row.product.includes(productPart));
  assert.equal(find("kikibeauty.lk", "CeraVe").position, POSITION.competitor_cheaper);
  assert.equal(find("shopglobal.lk", "CeraVe").position, POSITION.we_cheapest);
  assert.equal(find("halfscanned.lk", "CeraVe").position, POSITION.out_of_stock);
  assert.equal(find("kikibeauty.lk", "Nivea").position, POSITION.tie);
  assert.equal(find("shopglobal.lk", "Nivea").position, POSITION.removed);
  const cerave = priceRows.find((row) => row.brand_key === "cerave");
  assert.equal(pricePositionClass(cerave), "competitor_cheaper");
});

test("gap is signed (negative = they are cheaper) and blank when not comparable", () => {
  const { data } = build();
  const kiki = data.comparison.find((row) => row.store === "kikibeauty.lk" && row.product.includes("CeraVe"));
  assert.equal(kiki.gapLkr, -1950);
  assert.equal(kiki.gapPct, -12.2);
  assert.equal(typeof kiki.gapLkr, "number");
  const sold = data.comparison.find((row) => row.store === "halfscanned.lk");
  assert.equal(sold.gapLkr, null, "an out-of-stock offer has no live gap");
  assert.equal(sold.theirPrice, 15000, "but its last price is still shown");
});

test("cheapest available is Yes for exactly the lowest in-stock price", () => {
  const { data } = build();
  const cerave = data.comparison.filter((row) => row.product.includes("CeraVe"));
  assert.deepEqual(
    cerave.map((row) => [row.store, row.cheapest]).sort(),
    [["halfscanned.lk", "No"], ["kikibeauty.lk", "Yes"], ["shopglobal.lk", "No"]],
  );
});

test("our sale price and regular price come from the variant", () => {
  const { data } = build();
  const nivea = data.comparison.find((row) => row.product.includes("Nivea"));
  assert.equal(nivea.ourPrice, 1200);
  assert.equal(nivea.ourRegular, 1500);
  assert.equal(nivea.ourSale, 1200);
});

test("latest price move and stock move sit on the same row (30 days)", () => {
  const { data } = build();
  const kiki = data.comparison.find((row) => row.store === "kikibeauty.lk" && row.product.includes("CeraVe"));
  assert.equal(kiki.move, "Price decrease");
  assert.equal(kiki.prevPrice, 14500, "the LATEST move, not the older one");
  assert.equal(kiki.moveLkr, -500);
  assert.equal(kiki.movePct, -3.4);
  assert.equal(kiki.moves30, 2, "two moves in the window; the 45-day-old one is excluded");
  assert.equal(kiki.movedOn.toISOString().slice(0, 10), "2026-12-16");

  const sold = data.comparison.find((row) => row.store === "halfscanned.lk");
  assert.equal(sold.stockMove, "In stock → Out of stock");
  assert.equal(sold.move, "No change");
  assert.equal(sold.moves30, 0);

  const discount = data.comparison.find((row) => row.store === "shopglobal.lk" && row.product.includes("CeraVe"));
  assert.equal(discount.move, "Discount started");
  assert.equal(discount.moveLkr, -1000, "computed from the two prices when not stored");
});

test("Price Changes: matched offers only, newest first, stock events have no price", () => {
  const { data } = build();
  assert.equal(data.changes.length, 4, "e1,e2,e3,e6; e4 is too old and e5 is unmatched");
  assert.ok(!data.changes.some((row) => row.theirTitle === "Not ours"));
  const whens = data.changes.map((row) => row.when.getTime());
  assert.deepEqual(whens, [...whens].sort((a, b) => b - a));
  const stock = data.changes.find((row) => row.eventKey === "sold_out");
  assert.equal(stock.priceBefore, null);
  assert.equal(stock.changeLkr, null);
  assert.equal(stock.stockBefore, "In stock");
  assert.equal(stock.stockAfter, "Out of stock");
  const price = data.changes.find((row) => row.eventKey === "price_decrease");
  assert.equal(price.stockBefore, "");
  assert.equal(price.ourPrice, 15950);
  assert.equal(typeof price.priceAfter, "number");
});

test("Brand Presence: our rank, competitor counts and honest unknowns", () => {
  const { data } = build();
  const { competitors, rows } = data.brandPresence;
  assert.deepEqual(competitors.map((store) => store.domain), ["kikibeauty.lk", "shopglobal.lk", "halfscanned.lk"], "columns keep the order the route gives them");
  const half = competitors.find((store) => store.domain === "halfscanned.lk");
  assert.equal(half.notFullyScanned, true);
  const cerave = rows.find((row) => row.brand.toLowerCase() === "cerave");
  assert.equal(cerave.weCarry, "Yes");
  assert.equal(cerave.ourProducts, 1);
  assert.equal(cerave.ourInStock, 1);
  assert.equal(cerave.competitorsCarrying, 3);
  // All three competitors list one CeraVe product, none MORE than our one: rank 1 of 4.
  assert.equal(cerave.ourRank, 1);
  assert.equal(cerave.rankedAmong, 4);
  const kiki = competitors.find((store) => store.domain === "kikibeauty.lk");
  assert.equal(cerave.cells[kiki.id], 1);
  const other = rows.find((row) => row.brand.toLowerCase().includes("othercorp"));
  assert.equal(other.weCarry, "No");
  assert.equal(other.ourRank, null, "no rank for a brand we do not carry");
  const firstNo = rows.findIndex((row) => row.weCarry === "No");
  assert.ok(rows.slice(0, firstNo).every((row) => row.weCarry === "Yes"), "brands we carry come first");
  // A store that was not scanned in full is "Not verified", never a confident 0.
  const cetaphil = rows.find((row) => row.brand.toLowerCase() === "cetaphil");
  assert.equal(cetaphil.cells[half.id], NOT_VERIFIED);
});

test("offerPosition: unavailable reasons are not all called out of stock", () => {
  assert.equal(offerPosition({ available: false, stock_state: "out_of_stock" }), POSITION.out_of_stock);
  assert.equal(offerPosition({ available: false, stock_state: "in_stock", removed_at: day(1) }), POSITION.removed);
  assert.equal(offerPosition({ available: false, stock_state: "in_stock" }), POSITION.not_comparable);
  assert.equal(offerPosition({ available: false, stock_state: "in_stock", edition_relation: "unverified" }), POSITION.edition_unverified);
  assert.equal(offerPosition({ available: false, stock_state: "in_stock", edition_relation: "mismatch" }), POSITION.edition_differs);
  assert.equal(offerPosition({ available: true, difference_pct: null }), POSITION.not_comparable);
  assert.equal(offerPosition({ available: true, difference_pct: -2 }), POSITION.tie);
  assert.equal(offerPosition({ available: true, difference_pct: -2.01 }), POSITION.competitor_cheaper);
  assert.equal(offerPosition({ available: true, difference_pct: 2.01 }), POSITION.we_cheapest);
});

test("dates are shown in Sri Lanka time", () => {
  // 23:30 UTC on the 18th is 05:00 on the 19th in Colombo.
  assert.equal(colomboDate("2026-12-18T23:30:00Z").toISOString(), "2026-12-19T05:00:00.000Z");
  assert.equal(colomboDate("2026-12-18T23:30:00Z", { dateOnly: true }).toISOString(), "2026-12-19T00:00:00.000Z");
  assert.equal(colomboDate("not a date"), null);
  assert.equal(exportFileName("Supplement Vault", Date.parse("2026-12-18T23:30:00Z")), "supplement-vault-product-intel-2026-12-19.xlsx");
  assert.equal(exportFileName("", NOW), "company-product-intel-2026-12-19.xlsx");
});

test("download helpers read the server's file name and counts", () => {
  assert.equal(fileNameFrom('attachment; filename="a-b-2026-12-19.xlsx"'), "a-b-2026-12-19.xlsx");
  assert.equal(fileNameFrom(null), "product-intel-export.xlsx");
  assert.equal(fileNameFrom('attachment; filename="../../x.xlsx"'), ".._.._x.xlsx");
  assert.deepEqual(rowCountsFrom("12,340,56"), { brands: 12, comparison: 340, changes: 56 });
  assert.equal(rowCountsFrom("1,2"), null);
  assert.match(exportSummary("f.xlsx", { brands: 1, comparison: 1200, changes: 0 }), /1,200 comparison rows/);
});

test("the workbook has 3 sheets, frozen headers, filters and real numbers", async () => {
  const { data } = build();
  const buffer = await buildWorkbookBuffer(data, { brandName: "Supplement Vault" });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buffer);

  assert.deepEqual(book.worksheets.map((sheet) => sheet.name), ["Brand Presence", "Product vs Competitors", "Price Changes"]);
  for (const sheet of book.worksheets) {
    const view = sheet.views[0];
    assert.equal(view.state, "frozen");
    assert.equal(view.ySplit, 1, `${sheet.name}: header row frozen`);
    assert.ok(sheet.autoFilter, `${sheet.name}: filter on`);
    assert.ok(sheet.getRow(1).getCell(1).value, `${sheet.name}: header in row 1`);
  }

  const compare = book.getWorksheet("Product vs Competitors");
  const headers = compare.getRow(1).values.slice(1).map(String);
  for (const expected of ["Our product", "Competitor store", "Gap vs ours (%)", "Position", "Latest price move (30 days)", "Latest stock move (30 days)"]) {
    assert.ok(headers.some((header) => header.startsWith(expected)), `header ${expected}`);
  }
  for (const removed of ["Match confidence", "Suspect match flags", "Edition", "Record status"]) {
    assert.ok(!headers.some((header) => header.startsWith(removed)), `${removed} is removed`);
  }
  const col = (name) => headers.findIndex((header) => header.startsWith(name)) + 1;

  let kikiRow = null;
  let gapRow = null;
  compare.eachRow((row, number) => {
    if (number === 1) return;
    if (row.getCell(col("Competitor store")).value === "kikibeauty.lk" && String(row.getCell(col("Our product")).value).includes("CeraVe")) kikiRow = row;
    if (row.getCell(col("Position")).value === POSITION.no_offer) gapRow = row;
  });
  assert.ok(kikiRow, "found the Kiki / CeraVe row");
  const theirPrice = kikiRow.getCell(col("Their price now"));
  assert.equal(typeof theirPrice.value, "number");
  assert.equal(theirPrice.value, 14000);
  assert.equal(theirPrice.numFmt, "#,##0.00");
  assert.equal(kikiRow.getCell(col("Gap vs ours (LKR)")).value, -1950, "negative stays a negative number");
  assert.ok(kikiRow.getCell(col("Last seen")).value instanceof Date);
  const link = kikiRow.getCell(col("Listing")).value;
  assert.equal(link.text, "Open listing");
  assert.equal(link.hyperlink, "https://example.lk/o1");
  assert.equal(kikiRow.getCell(col("Position")).value, POSITION.competitor_cheaper);

  // Unknown is an empty cell, never 0 and never the word "null".
  assert.ok(gapRow, "found the no-offer row");
  assert.equal(gapRow.getCell(col("Their price now")).value, null);
  assert.equal(gapRow.getCell(col("Gap vs ours (LKR)")).value, null);

  const brands = book.getWorksheet("Brand Presence");
  const brandHeaders = brands.getRow(1).values.slice(1).map(String);
  assert.ok(brandHeaders.some((header) => header.startsWith("halfscanned.lk") && header.includes("not fully scanned")));
  assert.ok(brandHeaders.some((header) => header.startsWith("Competitors carrying (of 3)")));

  const changes = book.getWorksheet("Price Changes");
  assert.equal(changes.rowCount, 1 + data.changes.length);
});

test("an empty sheet says why instead of staying blank", async () => {
  const data = buildExportData({ now: NOW });
  const buffer = await buildWorkbookBuffer(data, { brandName: "X" });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buffer);
  assert.match(String(book.getWorksheet("Price Changes").getRow(2).getCell(1).value), /No price or stock changes/);
  assert.match(String(book.getWorksheet("Product vs Competitors").getRow(2).getCell(1).value), /No products to compare/);
});

test("a non-http listing URL is plain text, and a formula-looking title stays text", async () => {
  const { data } = build();
  data.comparison[0].url = "javascript:alert(1)";
  data.comparison[0].product = '=HYPERLINK("http://evil")';
  const buffer = await buildWorkbookBuffer(data, { brandName: "X" });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buffer);
  const sheet = book.getWorksheet("Product vs Competitors");
  const headers = sheet.getRow(1).values.slice(1).map(String);
  const url = sheet.getRow(2).getCell(headers.indexOf("Listing") + 1).value;
  assert.equal(typeof url, "string");
  const product = sheet.getRow(2).getCell(headers.indexOf("Our product") + 1).value;
  assert.equal(typeof product, "string");
  assert.equal(product, '=HYPERLINK("http://evil")');
});
