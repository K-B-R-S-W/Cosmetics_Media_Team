// Equivalence proof: run the ORIGINAL loader path (select *, sequential pages,
// MAX_ROWS 60000) inline and compare its KPI output with the optimised pipeline
// on the same data. The builders are shared, so a clean diff isolates the
// loader change.
//
// Usage: node scripts/compare_product_intel_legacy.mjs

import { writeFileSync } from "node:fs";

import { createClient } from "@supabase/supabase-js";

import {
  buildOverview,
  buildPriceRows,
  buildReviewQueue,
} from "../src/lib/productIntel/data.js";
import { computeKpis } from "../src/lib/productIntel/kpi.js";
import {
  matchesByOwn,
  offersById,
} from "../src/lib/productIntel/data.js";
import { loadOverviewData } from "../src/lib/productIntel/server.js";
import { buildStoreHealth } from "../src/lib/productIntel/data.js";
import { loadStores, loadStoreScans } from "../src/lib/productIntel/data.js";
import {
  buildStoreHealth as buildHealth,
} from "../src/lib/productIntel/data.js";

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);

const LEGACY_PAGE = 1000;
const LEGACY_MAX = 60000;

async function legacyFetchAll(table, select = "*") {
  // Same select and MAX_ROWS as the old code, but ordered by primary key:
  // an unordered deep offset is what made the old path time out, and the row
  // SET it returns is what the comparison needs.
  const rows = [];
  let from = 0;
  while (rows.length < LEGACY_MAX) {
    const { data, error } = await supabase
      .from(table)
      .select(select)
      .order("id")
      .range(from, from + LEGACY_PAGE - 1);
    if (error) throw error;
    if (!data?.length) break;
    rows.push(...data);
    if (data.length < LEGACY_PAGE) break;
    from += LEGACY_PAGE;
  }
  return rows;
}

async function legacyLoad() {
  const [stores, storeScans, ownProducts, ownVariants, matches] = await Promise.all([
    legacyFetchAll("product_intel_stores"),
    legacyFetchAll("product_intel_store_scans"),
    legacyFetchAll("product_intel_own_products"),
    legacyFetchAll("product_intel_own_variants"),
    legacyFetchAll("product_intel_matches"),
  ]);
  const offers = await legacyFetchAll("product_intel_offers");
  const rules = await legacyFetchAll("product_intel_exclusion_rules");
  return {
    stores,
    storeScans,
    ownProducts,
    ownVariants,
    matches,
    offers,
    rules,
    storeHealth: buildHealth(stores, storeScans),
  };
}

function exclusions(ownProducts, ownVariants, rules) {
  const productsById = Object.fromEntries(ownProducts.map((p) => [String(p.id), p]));
  const reasons = {};
  for (const variant of ownVariants) {
    const product = productsById[String(variant.own_product_id)] || {};
    const title = String(product.title || variant.title || "");
    const sku = String(variant.sku || "");
    const price = Number(variant.effective_price_lkr);
    const currency = String(variant.currency || "LKR").toUpperCase();
    for (const rule of rules) {
      const kind = String(rule.rule_type || "");
      const pattern = String(rule.pattern || "");
      const label = String(rule.reason || kind);
      if (kind === "sku_prefix" && pattern && sku.toUpperCase().startsWith(pattern.toUpperCase())) {
        reasons[String(variant.id)] = label;
        break;
      }
      if ((kind === "title_regex" || kind === "non_product") && pattern) {
        try {
          if (new RegExp(pattern, "i").test(title)) {
            reasons[String(variant.id)] = label;
            break;
          }
        } catch {
          continue;
        }
      }
      if (kind === "zero_price" && (!Number.isFinite(price) || price <= 0)) {
        reasons[String(variant.id)] = label;
        break;
      }
      if (kind === "non_lkr" && currency && currency !== "LKR") {
        reasons[String(variant.id)] = label;
        break;
      }
    }
  }
  return reasons;
}

function kpiOf(data, trustMode, exclusionReasons) {
  return computeKpis(
    data.ownVariants,
    matchesByOwn(data.matches),
    offersById(data.offers),
    {
      trustMode,
      storeHealth: data.storeHealth,
      storeIds: data.stores.map((store) => String(store.id)),
      exclusionReasons,
    },
  );
}

async function main() {
  const legacy = await legacyLoad();
  const modern = await loadOverviewData(supabase);

  const legacyExclusions = exclusions(legacy.ownProducts, legacy.ownVariants, legacy.rules);
  const modernExclusions = modern.exclusionReasons || {};
  const results = {};
  let allEqual = true;
  for (const mode of ["strict", "expanded"]) {
    const before = kpiOf(legacy, mode, legacyExclusions);
    const after = kpiOf(modern, mode, modernExclusions);
    const same = JSON.stringify(before) === JSON.stringify(after);
    allEqual = allEqual && same;
    results[mode] = {
      equal: same,
      legacy: before.totals,
      modern: after.totals,
      legacy_index: before.competitor_price_index,
      modern_index: after.competitor_price_index,
    };
    console.log(mode, same ? "IDENTICAL" : "DIFF");
    if (!same) {
      console.log("legacy", JSON.stringify(before.totals));
      console.log("modern", JSON.stringify(after.totals));
    }
  }

  // The overview payload also carries gaps and bars; compare the full object.
  const legacyOverview = buildOverview({
    ownProducts: legacy.ownProducts,
    ownVariants: legacy.ownVariants,
    matches: legacy.matches,
    offers: legacy.offers,
    stores: legacy.stores,
    storeHealth: legacy.storeHealth,
    events: [],
    exclusionReasons: legacyExclusions,
    trustMode: "strict",
  });
  const modernOverview = buildOverview({
    ownProducts: modern.ownProducts,
    ownVariants: modern.ownVariants,
    matches: modern.matches,
    offers: modern.offers,
    stores: modern.stores,
    storeHealth: modern.storeHealth,
    events: [],
    exclusionReasons: modernExclusions,
    trustMode: "strict",
  });
  const gapsEqual =
    JSON.stringify(legacyOverview.biggest_gaps) === JSON.stringify(modernOverview.biggest_gaps);
  console.log("biggest_gaps", gapsEqual ? "IDENTICAL" : "DIFF");
  allEqual = allEqual && gapsEqual;

  const rowsEqual =
    JSON.stringify(legacyOverview.kpis) === JSON.stringify(modernOverview.kpis);
  console.log("kpis", rowsEqual ? "IDENTICAL" : "DIFF");

  // Review row content for the first page.
  const reviewLegacy = buildReviewQueue({
    matches: legacy.matches.filter((m) => m.state === "pending"),
    ownVariants: legacy.ownVariants,
    ownProducts: legacy.ownProducts,
    offers: legacy.offers,
    stores: legacy.stores,
  });
  const reviewModern = buildReviewQueue({
    matches: modern.matches.filter((m) => m.state === "pending"),
    ownVariants: modern.ownVariants,
    ownProducts: modern.ownProducts,
    offers: modern.offers,
    stores: modern.stores,
  });
  const reviewEqual = JSON.stringify(reviewLegacy) === JSON.stringify(reviewModern);
  console.log("review_rows", reviewEqual ? "IDENTICAL" : "DIFF", reviewLegacy.length, reviewModern.length);
  allEqual = allEqual && reviewEqual;

  results.all_equal = allEqual;
  writeFileSync(
    process.argv.includes("--json")
      ? process.argv[process.argv.indexOf("--json") + 1]
      : "legacy_compare.json",
    JSON.stringify(results, null, 2),
  );
  console.log(allEqual ? "ALL_EQUAL" : "DIFFERENCES_FOUND");
}

main().catch((error) => {
  console.log("FAILED", error?.message || JSON.stringify(error));
  process.exit(1);
});
