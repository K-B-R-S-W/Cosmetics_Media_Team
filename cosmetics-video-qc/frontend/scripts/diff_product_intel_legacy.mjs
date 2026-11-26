// Narrow the legacy/new difference to an exact path.

import { createClient } from "@supabase/supabase-js";

import {
  buildOverview,
  buildReviewQueue,
  matchesByOwn,
  offersById,
} from "../src/lib/productIntel/data.js";
import { computeKpis } from "../src/lib/productIntel/kpi.js";
import { loadOverviewData } from "../src/lib/productIntel/server.js";
import { buildStoreHealth } from "../src/lib/productIntel/data.js";

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);

const PAGE = 1000;
const MAX = 60000;

async function legacyFetchAll(table, select = "*") {
  const rows = [];
  let from = 0;
  while (rows.length < MAX) {
    const { data, error } = await supabase
      .from(table)
      .select(select)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw error;
    if (!data?.length) break;
    rows.push(...data);
    if (data.length < PAGE) break;
    from += PAGE;
  }
  return rows;
}

function diff(a, b, path = "", out = []) {
  if (a === b) return out;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") {
    out.push({ path, a, b });
    return out;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    diff(a[key], b[key], path ? `${path}.${key}` : key, out);
  }
  return out;
}

async function main() {
  const [stores, storeScans, ownProducts, ownVariants, matches, offers, rules] =
    await Promise.all([
      legacyFetchAll("product_intel_stores"),
      legacyFetchAll("product_intel_store_scans"),
      legacyFetchAll("product_intel_own_products"),
      legacyFetchAll("product_intel_own_variants"),
      legacyFetchAll("product_intel_matches"),
      legacyFetchAll("product_intel_offers"),
      legacyFetchAll("product_intel_exclusion_rules"),
    ]);
  const legacy = {
    stores,
    ownProducts,
    ownVariants,
    matches,
    offers,
    rules,
    storeHealth: buildStoreHealth(stores, storeScans),
  };
  const modern = await loadOverviewData(supabase);

  const productsById = Object.fromEntries(ownProducts.map((p) => [String(p.id), p]));
  const legacyExclusions = {};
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
        legacyExclusions[String(variant.id)] = label;
        break;
      }
      if ((kind === "title_regex" || kind === "non_product") && pattern) {
        try {
          if (new RegExp(pattern, "i").test(title)) {
            legacyExclusions[String(variant.id)] = label;
            break;
          }
        } catch {
          continue;
        }
      }
      if (kind === "zero_price" && (!Number.isFinite(price) || price <= 0)) {
        legacyExclusions[String(variant.id)] = label;
        break;
      }
      if (kind === "non_lkr" && currency && currency !== "LKR") {
        legacyExclusions[String(variant.id)] = label;
        break;
      }
    }
  }
  const modernExclusions = modern.exclusionReasons || {};
  // Which reason names an exclusion can depend on rule order when several rules
  // match; the equivalent question is whether the excluded id SET is identical.
  const legacyExcluded = new Set(Object.keys(legacyExclusions));
  const modernExcluded = new Set(Object.keys(modernExclusions));
  const onlyLegacy = [...legacyExcluded].filter((id) => !modernExcluded.has(id));
  const onlyModern = [...modernExcluded].filter((id) => !legacyExcluded.has(id));
  console.log(
    "excluded_ids_equal",
    onlyLegacy.length === 0 && onlyModern.length === 0,
    "legacy",
    legacyExcluded.size,
    "modern",
    modernExcluded.size,
  );

  for (const mode of ["strict", "expanded"]) {
    const a = computeKpis(ownVariants, matchesByOwn(matches), offersById(offers), {
      trustMode: mode,
      storeHealth: legacy.storeHealth,
      storeIds: stores.map((s) => String(s.id)),
      exclusionReasons: legacyExclusions,
    });
    const b = computeKpis(modern.ownVariants, matchesByOwn(modern.matches), offersById(modern.offers), {
      trustMode: mode,
      storeHealth: modern.storeHealth,
      storeIds: modern.stores.map((s) => String(s.id)),
      exclusionReasons: modernExclusions,
    });
    // Store bars are positional arrays; compare them keyed by store id.
    const normalise = (value) => ({
      ...value,
      store_bars: [...value.store_bars].sort((left, right) =>
        String(left.store_id).localeCompare(String(right.store_id)),
      ),
      statuses: Object.fromEntries(
        Object.entries(value.statuses || {}).sort(([left], [right]) =>
          left.localeCompare(right),
        ),
      ),
    });
    const d = diff(normalise(a), normalise(b));
    console.log("kpi", mode, "semantic_diffs", d.length, JSON.stringify(d.slice(0, 8)));
  }

  const a = buildReviewQueue({
    matches: matches.filter((m) => m.state === "pending"),
    ownVariants,
    ownProducts,
    offers,
    stores,
  });
  const b = buildReviewQueue({
    matches: modern.matches.filter((m) => m.state === "pending"),
    ownVariants: modern.ownVariants,
    ownProducts: modern.ownProducts,
    offers: modern.offers,
    stores: modern.stores,
  });
  // Bulk rows intentionally omit the evidence blob; that is the optimisation.
  const strip = (rows) => rows.map((row) => ({ ...row, evidence: undefined }));
  const d = diff(strip(a), strip(b));
  console.log("review semantic diffs", d.length, JSON.stringify(d.slice(0, 4)));
  const first = a[0];
  const firstEvidenceKeys = Object.keys(first?.evidence || {}).sort();
  console.log("legacy_first_evidence_keys", JSON.stringify(firstEvidenceKeys));
}

main().catch((error) => {
  console.log("FAILED", error?.message || JSON.stringify(error));
  process.exit(1);
});
