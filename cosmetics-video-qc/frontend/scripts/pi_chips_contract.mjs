/**
 * CHECKPOINT 13 D15.5 evidence: the exclusive chip counts on REAL data, before
 * and after, plus the split of the old "no competitor offer" 799.
 *
 *   node --env-file=.env.local scripts/pi13_chips.mjs
 */
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);
const server = await import("../src/lib/productIntel/server.js");
const data = await import("../src/lib/productIntel/data.js");
const filters = await import("../src/lib/productIntel/filters.js");
const priceRows = await import("../src/lib/productIntel/priceRows.js");

const priceData = await server.loadPriceData(supabase);
const built = data.buildPriceRows(priceData);
const compact = priceRows.fromCompactPayload(
  priceRows.toCompactPayload({ rows: built, stores: priceData.stores.filter((s) => !s.is_own) }),
);
const rows = compact.rows;

// OLD behaviour: each chip counted any membership, so they overlapped.
const oldChips = {
  all: rows.length,
  competitor_cheaper: rows.filter((r) => (r.positions || []).includes("competitor_cheaper")).length,
  tie: rows.filter((r) => (r.positions || []).includes("tie")).length,
  we_cheapest: rows.filter((r) => (r.positions || []).includes("we_cheapest")).length,
  no_offer: rows.filter((r) => !r.offers_available).length,
};
const oldSum = oldChips.competitor_cheaper + oldChips.tie + oldChips.we_cheapest + oldChips.no_offer;

const counts = filters.pricePositionCounts(rows);
const sum = filters.PRICE_POSITION_CLASSES.reduce((total, key) => total + counts[key], 0);

// The old "799" split into its two real causes.
const noOfferSplit = {
  no_stock: counts.no_stock,
  no_offer: counts.no_offer,
};

// Verify each chip's count equals the rows it selects.
const selectionCheck = {};
for (const key of [...filters.PRICE_POSITION_CLASSES, ""]) {
  const selected = filters.filterPriceRows(rows, {
    brand: "", store: "", status: "", position: key, stock: "",
    minGap: null, edition: "", family: "", q: "",
  });
  selectionCheck[key || "all"] = {
    chip_count: key ? counts[key] : counts.all,
    rows_selected: selected.length,
    agrees: (key ? counts[key] : counts.all) === selected.length,
  };
}

const overlappingRows = rows.filter((r) => (r.positions || []).length > 1).length;

console.log(
  JSON.stringify(
    {
      all_rows: rows.length,
      old_exclusive_claimed: oldChips,
      old_sum: oldSum,
      old_overcount: oldSum - rows.length,
      rows_with_multiple_positions: overlappingRows,
      new_counts: counts,
      new_sum: sum,
      adds_up: sum === counts.all,
      the_old_799_split: noOfferSplit,
      no_offer_detail: {
        has_matches_but_none_in_stock: rows.filter(
          (r) => !r.offers_available && (r.offers_total || 0) > 0,
        ).length,
        truly_no_match: rows.filter(
          (r) => !r.offers_available && (r.offers_total || 0) === 0,
        ).length,
      },
      selection_check: selectionCheck,
      every_chip_matches_its_rows: Object.values(selectionCheck).every((item) => item.agrees),
    },
    null,
    2,
  ),
);
