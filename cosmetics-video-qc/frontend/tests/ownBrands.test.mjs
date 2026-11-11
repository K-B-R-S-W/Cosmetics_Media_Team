import test from "node:test";
import assert from "node:assert/strict";

import { buildCompetitorRecords } from "../src/lib/competitorStore.js";
import {
  MAX_OWN_BRANDS,
  ownBrandNames,
  ownBrandsValidationError,
  splitCompetitorsByScope,
} from "../src/lib/ownBrands.js";

test("P20 own rows are flagged is_own=true and normalised like tracked rows", () => {
  const built = buildCompetitorRecords([{
    name: "  Cosmetics.lk ",
    instagram_handle: "@cosmetics.lk",
    tiktok_handle: "tiktok.com/@cosmetics.lk",
    facebook_url: "facebook.com/cosmeticslk",
    youtube_url: "@cosmeticslk",
    website_domain: "https://www.Cosmetics.lk/shop",
  }], { isOwn: true });

  assert.equal(built.records.length, 4);
  assert.ok(built.records.every((record) => record.is_own === true));
  assert.equal(built.records.find((record) => record.platform === "instagram").handle, "https://www.instagram.com/cosmetics.lk");
  assert.equal(built.records.find((record) => record.platform === "tiktok").handle, "https://www.tiktok.com/@cosmetics.lk");
  assert.equal(built.records.find((record) => record.platform === "youtube").handle, "https://www.youtube.com/@cosmeticslk");
  assert.equal(built.records[0].website_domain, "cosmetics.lk");
});

test("P20 a tracked save never sends is_own, so it cannot flip an own row", () => {
  const built = buildCompetitorRecords([{ name: "Spa Ceylon", instagram_handle: "https://instagram.com/spaceylon" }]);
  assert.equal(built.records.length, 1);
  assert.equal("is_own" in built.records[0], false);
});

test("P20 own and tracked rows are separate and never mixed", () => {
  const rows = [
    { id: "a", name: "Cosmetics.lk", is_own: true },
    { id: "b", name: "Spa Ceylon", is_own: false },
    { id: "c", name: "Cosmetics.lk", is_own: true },
  ];
  const split = splitCompetitorsByScope(rows);
  assert.deepEqual(split.own.map((row) => row.id), ["a", "c"]);
  assert.deepEqual(split.tracked.map((row) => row.id), ["b"]);
});

test("P20 the own block is limited to two brands", () => {
  assert.equal(MAX_OWN_BRANDS, 2);
  const three = ["A", "B", "C"].map((name) => ({ name, instagram_handle: "https://instagram.com/x" }));
  assert.match(ownBrandsValidationError(three), /limited to 2 brands/);
  assert.deepEqual(ownBrandNames([{ name: "A" }, { name: " a " }, { name: "B" }]), ["A", "B"]);
});

test("P20 an own brand needs a name and at least one platform link", () => {
  assert.match(ownBrandsValidationError([{ name: "", instagram_handle: "https://instagram.com/x" }]), /display name/);
  assert.match(ownBrandsValidationError([{ name: "Cosmetics.lk" }]), /at least one platform link/);
  assert.equal(ownBrandsValidationError([{ name: "Cosmetics.lk", instagram_handle: "https://instagram.com/x" }]), null);
});
