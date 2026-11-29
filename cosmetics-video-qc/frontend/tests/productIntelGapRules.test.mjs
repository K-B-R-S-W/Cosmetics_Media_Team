import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ITEM_TYPE_WORDS,
  TEXTURE_WORDS,
  bundleMarker,
  gapEligibility,
  packRatio,
  productTypeSet,
} from "../src/lib/productIntel/gapRules.js";
import {
  storeNameKeys,
  storeVendorKey,
  isStoreName,
} from "../src/lib/productIntel/text.js";

/**
 * CHECKPOINT 14 D14.1b — the bundle and pack rule that keeps a real match out of
 * the Dashboard's gap figures without unmatching it.
 *
 * The four pairs below are the owner's own examples from the real screenshots, so
 * they are the acceptance criteria.
 */

test("the owner's four reported pairs are all excluded", () => {
  const pairs = [
    {
      ourTitle: "OGX Biotin and Collagen Shampoo 385ml",
      theirTitle: "OGX Biotin & Collagen Shampoo & Conditioner 385ml",
      ourPrice: 5950,
      theirPrice: 11800,
      reason: "bundle",
    },
    {
      ourTitle: "OGX Frizz Free Keratin Smoothing Oil Shampoo 385ml",
      theirTitle: "OGX Keratin Smoothing Oil Shampoo & Conditioner",
      ourPrice: 5950,
      theirPrice: 11450,
      reason: "bundle",
    },
    {
      ourTitle: "Cerave Healing Ointment 85g",
      theirTitle: "CeraVe Healing Ointment 85g",
      ourPrice: 3960,
      theirPrice: 7900,
      reason: "pack_ratio",
    },
    {
      ourTitle: "The Body Shop Vitamin C Glow Revealing Liquid Peel 100ml",
      theirTitle: "The Body Shop Vitamin C Glow Liquid Peel 100ml",
      ourPrice: 5250,
      theirPrice: 10950,
      reason: "pack_ratio",
    },
  ];
  for (const pair of pairs) {
    const verdict = gapEligibility(pair);
    assert.equal(verdict.excluded, true, `${pair.ourTitle} must be excluded`);
    assert.equal(verdict.reason, pair.reason, `${pair.ourTitle} reason`);
  }
});

test("a single-product pair with a genuine premium is NOT excluded", () => {
  const verdict = gapEligibility({
    ourTitle: "Aveeno Baby Bubble Bath 568ml",
    theirTitle: "Aveeno Baby Bubble Bath 568ml",
    ourPrice: 6000,
    theirPrice: 10750,
  });
  assert.equal(verdict.excluded, false);
  assert.equal(verdict.reason, null);
});

test("the product-type SET is what differs, not the count of words", () => {
  // shampoo vs shampoo + conditioner: one bottle against a two-item pack.
  assert.deepEqual(productTypeSet("OGX Biotin Shampoo"), ["shampoo"]);
  assert.deepEqual(productTypeSet("OGX Biotin & Collagen Shampoo & Conditioner"), [
    "conditioner",
    "shampoo",
  ]);
  // The ampersand and "and" normalise to the same set.
  assert.deepEqual(
    productTypeSet("Shampoo and Conditioner"),
    productTypeSet("Shampoo &amp; Conditioner"),
  );
});

test("a texture word never makes two identical titles differ", () => {
  // "Body Oil" and "Body Oil Gel" are one bottle described two ways.
  const verdict = gapEligibility({
    ourTitle: "Vaseline Body Oil 200ml",
    theirTitle: "Vaseline Body Oil Gel 200ml",
    ourPrice: 1000,
    theirPrice: 1500,
  });
  assert.equal(verdict.excluded, false, "a texture word is not a second product");
});

test("bundle markers are detected, and '2 in 1' is not one", () => {
  assert.equal(bundleMarker("Cleanser Set"), true);
  assert.equal(bundleMarker("Pack of 2"), true);
  assert.equal(bundleMarker("Serum x2"), true);
  assert.equal(bundleMarker("Shampoo duo"), true);
  assert.equal(bundleMarker("Shampoo with free gift"), true);
  // The owner's 0b.5 decision.
  assert.equal(bundleMarker("2 in 1 Shampoo and Conditioner"), false);
  assert.equal(bundleMarker("CeraVe Moisturising Cream 454g"), false);
});

test("the pack ratio triggers within 8 percent of an integer of 2 or more", () => {
  // Exactly 2x.
  assert.equal(packRatio(1000, 2000), true);
  // Inside the band: 1.94x and 2.06x.
  assert.equal(packRatio(1000, 1940), true);
  assert.equal(packRatio(1000, 2060), true);
  // 3x too.
  assert.equal(packRatio(1000, 3000), true);
  // Outside the band.
  assert.equal(packRatio(1000, 1800), false);
  assert.equal(packRatio(1000, 2200), false);
  // 1.999x is 0.05% from 2x, so it IS inside the band: an "almost exactly double"
  // listing is the pack case this rule exists for, not a premium.
  assert.equal(packRatio(1000, 1999), true);
  // Genuinely below the band.
  assert.equal(packRatio(1000, 1500), false);
  // Guard against nonsense input.
  assert.equal(packRatio(0, 2000), false);
  assert.equal(packRatio(1000, 0), false);
  assert.equal(packRatio(null, null), false);
});

test("a different product type set on OUR side is caught too", () => {
  const verdict = gapEligibility({
    ourTitle: "Toner and Serum Duo",
    theirTitle: "Toner 200ml",
    ourPrice: 3000,
    theirPrice: 3200,
  });
  assert.equal(verdict.excluded, true);
  assert.equal(verdict.reason, "bundle");
});

test("the vocabulary mirrors the Python matcher, so the two cannot drift", () => {
  // The rule must mean the same thing in the worker and in the browser. This reads
  // normalise.py and compares the word lists, so adding a product type to one side
  // without the other FAILS here.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const pyPath = path.resolve(here, "..", "..", "backend", "product_intel", "normalise.py");
  const source = fs.readFileSync(pyPath, "utf-8");

  const block = source.match(/ITEM_TYPE_WORDS = \{([\s\S]*?)\}/);
  assert.ok(block, "ITEM_TYPE_WORDS must exist in normalise.py");
  const pythonWords = [...block[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]).sort();

  assert.deepEqual(
    [...ITEM_TYPE_WORDS].sort(),
    pythonWords,
    "the JS and Python item-type vocabularies must match exactly",
  );

  const textureBlock = source.match(/TEXTURE_WORDS = \{([\s\S]*?)\}/);
  assert.ok(textureBlock, "TEXTURE_WORDS must exist in normalise.py");
  const pythonTexture = [...textureBlock[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual([...TEXTURE_WORDS].sort(), pythonTexture);
});

// --- D14.3: the store-name brand rule --------------------------------------

test("a store domain yields the vendor forms a catalogue actually uses", () => {
  const keys = storeNameKeys([{ domain: "cosmetics.lk" }]);
  // The realistic spellings of the same store.
  for (const form of ["cosmeticslk", "cosmeticslk", "cosmetics"]) {
    assert.equal(storeVendorKey(form, keys), form, `${form} must be recognised`);
  }
  // A real brand is not claimed.
  assert.equal(storeVendorKey("cerave", keys), "");
  assert.equal(storeVendorKey("loreal", keys), "");
});

test("the rule is data-driven, so a new store is handled with no code change", () => {
  const before = storeNameKeys([{ domain: "cosmetics.lk" }]);
  assert.equal(storeVendorKey("brandnewstorelk", before), "");
  const after = storeNameKeys([{ domain: "cosmetics.lk" }, { domain: "brandnewstore.lk" }]);
  assert.equal(storeVendorKey("brandnewstorelk", after), "brandnewstorelk");
});

test("a multi-label domain uses its name label, not the public suffix", () => {
  const keys = storeNameKeys([{ domain: "lk.spaceylon.com" }]);
  assert.equal(storeVendorKey("spaceylon", keys), "spaceylon");
  assert.equal(storeVendorKey("lkspaceyloncom", keys), "lkspaceyloncom");
  // "lk" and "com" alone must never be claimed.
  assert.equal(storeVendorKey("lk", keys), "");
  assert.equal(storeVendorKey("com", keys), "");
});

test("the four real 'Cosmetics.lk' rows are recognised by their LABEL", () => {
  // The real defect: the keys were topic words, the label was the store name.
  const keys = storeNameKeys([{ domain: "cosmetics.lk" }]);
  for (const key of ["beautyconsultation", "dryness", "hyperpigmentation", "uneven"]) {
    // The KEY is a legitimate word, so it is not a store name...
    assert.equal(storeVendorKey(key, keys), "");
    // ...but the LABEL those rows resolved to is, which is what must be dropped.
    assert.equal(isStoreName("Cosmetics.lk", keys), true);
  }
});

test("a genuine brand whose name contains a store word is not dropped", () => {
  const keys = storeNameKeys([{ domain: "cosmetics.lk" }]);
  assert.equal(isStoreName("Seren Cosmetics", keys), false);
  assert.equal(isStoreName("Hero Cosmetics", keys), false);
  assert.equal(isStoreName("VT Cosmetics", keys), false);
});

test("short domains cannot swallow a brand", () => {
  // A one-word, short domain must not claim every brand that shares its letters.
  const keys = storeNameKeys([{ domain: "shop.lk" }]);
  assert.equal(storeVendorKey("shop", keys), "");
});
