import { test } from "node:test";
import assert from "node:assert/strict";
import { brandKeysFromProfile, otherCompany, ownAliases, ownRules } from "../src/lib/productIntel/companyVocab.js";
import { DEFAULT_PRIORITY_BRANDS, loadPriorityBrands } from "../src/lib/productIntel/server.js";

const db = (rowsByKey) => ({
  from: () => ({
    select: () => ({
      eq: (_column, key) => ({ limit: async () => ({ data: rowsByKey[key] ? [{ value: rowsByKey[key] }] : [], error: null }) }),
    }),
  }),
});
const profile = { name: "Other Co", websites: ["otherco.lk"], brand_catalog: ["Other Co", "otherco.lk", "Optimum Nutrition | ON", "BB Lab"] };

test("who counts as another company", () => {
  assert.equal(otherCompany({}, { isDefault: true }), false);
  assert.equal(otherCompany({ COMPANY_KEY: "cosmetics" }, { isDefault: true }), false);
  assert.equal(otherCompany({ COMPANY_KEY: "supplement-vault" }, { isDefault: true }), true);
  assert.equal(otherCompany({}, { isDefault: false }), true);
});

test("seeded aliases and the BU rule are dropped only for another company", () => {
  const aliases = [{ alias_key: "k", canonical_key: "ksecret" }, { alias_key: "on", canonical_key: "optimumnutrition" }];
  assert.deepEqual(ownAliases(aliases, true), [aliases[1]]);
  assert.equal(ownAliases(aliases, false), aliases);
  const rules = [{ rule_key: "bundle_sku_prefix" }, { rule_key: "zero_or_missing_price" }];
  assert.deepEqual(ownRules(rules, true), [rules[1]]);
  assert.equal(ownRules(rules, false), rules);
});

test("brand keys come from the company profile", () => {
  assert.deepEqual(brandKeysFromProfile(profile), ["optimumnutrition", "bblab"]);
  assert.deepEqual(brandKeysFromProfile(null), []);
});

test("another company with no saved list gets its own brands, never the beauty list", async () => {
  assert.deepEqual(await loadPriorityBrands(db({ company_profile: profile }), true), ["optimumnutrition", "bblab"]);
  assert.deepEqual(await loadPriorityBrands(db({}), true), []);
});

test("the original company with no saved list keeps the built-in one", async () => {
  assert.equal(await loadPriorityBrands(db({}), false), DEFAULT_PRIORITY_BRANDS);
});

test("a saved list wins for both", async () => {
  const saved = { product_intel_priority_brands: ["now", "gnc"] };
  assert.deepEqual(await loadPriorityBrands(db(saved), true), ["now", "gnc"]);
  assert.deepEqual(await loadPriorityBrands(db(saved), false), ["now", "gnc"]);
});
