// Compact Price Comparison rows for the `prices_rows` snapshot.
//
// Two rules make this safe and small:
//
// 1. The rows are DERIVED from buildPriceRows, not rebuilt. Whatever the server
//    path computes is what the client filters, so the two cannot diverge.
// 2. The payload is column-oriented: one header list plus one value array per
//    row. Repeating ~25 JSON keys on 1,239 rows costs about 300 KB on its own.
//    `search` and `family_key` are omitted and recomputed on the client with
//    the exact same functions.

import { familyKey } from "./text.js";

/** Fields carried to the browser, in order. */
export const PRICE_COLUMNS = [
  "id",
  "name",
  "brand_key",
  "brand",
  "sku",
  "our_price",
  "our_regular",
  "our_sale",
  "our_stock",
  "status",
  "offers_available",
  "offers_total",
  "cheapest",
  "difference_lkr",
  "gap_pct",
  "gap_lkr",
  "unit_price_ours",
  "unit_price_competitor",
  "confidence",
  "positions",
  "store_ids",
  "stock_states",
  "editions",
  "max_cheaper_gap_pct",
  "size",
  "in_stock_count",
  "store_count",
  // CHECKPOINT 16: the row thumbnail. Appended LAST on purpose: the payload is
  // positional, so a new column at the end is the only append that cannot shift an
  // older column's index. `image_source` is deliberately NOT carried — it stays on
  // the server-side row, because the UI does not need to know which side supplied it
  // and a second URL-length column would double the growth.
  "image_url",
  "suspect_matches",
  "priority",
];

/** Compact codes for the small enum sets. */
const POSITION_CODES = {
  competitor_cheaper: "c",
  tie: "t",
  we_cheapest: "w",
};
const STOCK_CODES = { in_stock: "i", out_of_stock: "o", unknown: "u" };
const EDITION_CODES = {
  same: "s",
  not_stated: "n",
  unverified: "u",
  mismatch: "m",
};

function encodeList(values, codes) {
  if (!Array.isArray(values) || values.length === 0) return "";
  return values.map((value) => codes[value] ?? "?").join("");
}

function decodeList(value, codes) {
  if (!value) return [];
  const reverse = Object.fromEntries(Object.entries(codes).map(([key, code]) => [code, key]));
  return [...value].map((code) => reverse[code]).filter(Boolean);
}

/**
 * Column-oriented payload.
 *
 * `store_index[s.id]` maps a store UUID to its short position in
 * `filter_options.stores`, so `store_ids` carries one character per store
 * instead of a 36-character UUID.
 */
export function toCompactPayload({ rows, stores }) {
  const storeList = (stores || []).map((store) => ({ id: store.id, domain: store.domain }));
  const storeIndex = new Map(storeList.map((store, index) => [String(store.id), index]));
  const values = rows.map((row) => [
    row.id,
    row.name,
    row.brand_key,
    row.brand,
    row.sku,
    row.our_price,
    row.our_regular,
    row.our_sale,
    row.our_stock,
    row.status,
    row.offers_available,
    row.offers_total,
    row.cheapest,
    row.difference_lkr,
    row.gap_pct,
    row.gap_lkr,
    row.unit_price?.ours ?? null,
    row.unit_price?.competitor ?? null,
    row.confidence,
    encodeList(row.positions, POSITION_CODES),
    // Delimited because a store index can exceed 9: "10" must not read as 1, 0.
    (row.store_ids || [])
      .map((storeId) => storeIndex.get(String(storeId)))
      .filter((index) => index !== undefined)
      .join("."),
    encodeList(row.stock_states, STOCK_CODES),
    encodeList(row.editions, EDITION_CODES),
    row.max_cheaper_gap_pct,
    row.size ?? null,
    (row.stores_in_stock || []).length,
    (row.store_ids || []).length,
    // Must stay in the SAME position as "image_url" in PRICE_COLUMNS. A test pins the
    // two arrays to one length so a value cannot silently land in the wrong column.
    row.image_url ?? null,
    row.suspect_matches || 0,
    row.priority || "not_enough",
  ]);
  return {
    columns: PRICE_COLUMNS,
    values,
    total: rows.length,
    filter_options: {
      brands: [...new Set(rows.map((row) => row.brand_key))].filter(Boolean).sort(),
      stores: storeList,
      families: [...new Set(rows.map((row) => row.family_key))].filter(Boolean).sort(),
    },
  };
}

/** Turn the column payload back into row objects, recomputing search/family. */
export function fromCompactPayload(payload) {
  if (!payload || !Array.isArray(payload.columns) || !Array.isArray(payload.values)) {
    return { rows: [], filter_options: payload?.filter_options || { brands: [], stores: [], families: [] } };
  }
  const stores = payload.filter_options?.stores || [];
  const index = Object.fromEntries(payload.columns.map((name, position) => [name, position]));
  const rows = payload.values.map((values) => {
    const row = {
      id: values[index.id],
      name: values[index.name],
      brand_key: values[index.brand_key],
      brand: values[index.brand],
      sku: values[index.sku],
      our_price: values[index.our_price],
      our_regular: values[index.our_regular],
      our_sale: values[index.our_sale],
      our_stock: values[index.our_stock],
      status: values[index.status],
      offers_available: values[index.offers_available],
      offers_total: values[index.offers_total],
      cheapest: values[index.cheapest],
      difference_lkr: values[index.difference_lkr],
      gap_pct: values[index.gap_pct],
      gap_lkr: values[index.gap_lkr],
      unit_price: {
        ours: values[index.unit_price_ours],
        competitor: values[index.unit_price_competitor],
      },
      confidence: values[index.confidence],
      positions: decodeList(values[index.positions], POSITION_CODES),
      store_ids: String(values[index.store_ids] || "")
        .split(".")
        .filter((part) => part !== "")
        .map((part) => stores[Number(part)])
        .filter(Boolean)
        .map((store) => String(store.id)),
      stock_states: decodeList(values[index.stock_states], STOCK_CODES),
      editions: decodeList(values[index.editions], EDITION_CODES),
      max_cheaper_gap_pct: values[index.max_cheaper_gap_pct],
      size: values[index.size],
      in_stock_count: values[index.in_stock_count] ?? null,
      store_count: values[index.store_count] ?? null,
      // CHECKPOINT 16: read defensively. A stored payload written before this column
      // existed has no `image_url` key, so `index.image_url` is undefined and
      // `values[undefined]` is undefined — `?? null` turns that into null rather than
      // an error or an "undefined" string. That is what makes the transition safe.
      image_url: values[index.image_url] ?? null,
      suspect_matches: values[index.suspect_matches] ?? 0,
      priority: values[index.priority] ?? "not_enough",
    };
    row.family_key = familyKey({ brand: row.brand_key, title: row.name });
    row.search = `${row.brand_key} ${row.name} ${row.sku || ""} ${row.brand || ""}`.toLowerCase();
    row.variants = [];
    return row;
  });
  return {
    rows,
    total: rows.length,
    filter_options: payload.filter_options || { brands: [], stores: [], families: [] },
  };
}
