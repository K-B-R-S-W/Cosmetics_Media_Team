import test from "node:test";
import assert from "node:assert/strict";

import {
  buildCompetitorRecords,
  competitorDomains,
  normalizeDomain,
  normalizeDomains,
  parseCompetitorImport,
  websiteFields,
} from "../src/lib/competitorStore.js";

/**
 * P5 STEP 1 — the website domain is its own field.
 *
 * These are the same cases the Python twin is tested with
 * (backend/tests/test_website_domain.py), so the settings page and the backend cannot
 * drift apart.
 */

test("normalizeDomain returns the bare lowercase host", () => {
  assert.equal(normalizeDomain("beautyharbour.lk/en"), "beautyharbour.lk");
  assert.equal(normalizeDomain("blushme.lk/"), "blushme.lk");
  assert.equal(normalizeDomain("https://www.Spaceylon.com/x"), "spaceylon.com");
  assert.equal(normalizeDomain("  HTTPS://WWW.Janet.LK/products?x=1 "), "janet.lk");
  assert.equal(normalizeDomain("lk.spaceylon.com"), "lk.spaceylon.com");
  assert.equal(normalizeDomain("brand.lk."), "brand.lk");
});

test("normalizeDomain rejects social links, handles and junk", () => {
  for (const value of [
    "",
    null,
    undefined,
    "   ",
    "instagram.com/blushme",
    "https://www.tiktok.com/@blushme.lk",
    "facebook.com/blushme",
    "linktr.ee/blushme",
    "janetsl",
    "192.168.0.1",
    "http://localhost:3000",
    "brand",
    "brand.123",
    "not a domain",
  ]) {
    assert.equal(normalizeDomain(value), null, `expected null for ${String(value)}`);
  }
});

test("normalizeDomains is bounded, unique and accepts a comma string", () => {
  assert.deepEqual(normalizeDomains(["Spaceylon.com", "spaceylon.com", "lk.spaceylon.com"]), [
    "spaceylon.com",
    "lk.spaceylon.com",
  ]);
  assert.deepEqual(normalizeDomains("a.lk, b.lk c.lk d.lk"), ["a.lk", "b.lk", "c.lk"]);
  assert.deepEqual(normalizeDomains(null), []);
});

test("competitorDomains puts the primary first and drops duplicates", () => {
  assert.deepEqual(
    competitorDomains({ website_domain: "lk.spaceylon.com", alternate_domains: ["spaceylon.com", "lk.spaceylon.com"] }),
    ["lk.spaceylon.com", "spaceylon.com"],
  );
  assert.deepEqual(competitorDomains({}), []);
});

test("websiteFields reads both file shapes and never treats a link as a website", () => {
  assert.deepEqual(websiteFields({ profile_url: "blushme.lk/" }), {
    websiteDomain: "blushme.lk",
    alternateDomains: [],
  });
  assert.deepEqual(
    websiteFields({ website_domain: "lk.spaceylon.com", alternate_domains: ["spaceylon.com"] }),
    { websiteDomain: "lk.spaceylon.com", alternateDomains: ["spaceylon.com"] },
  );
  assert.deepEqual(websiteFields({ profile_url: "https://www.tiktok.com/@janetsrilanka" }), {
    websiteDomain: null,
    alternateDomains: [],
  });
});

test("buildCompetitorRecords carries the website on every platform row", () => {
  const built = buildCompetitorRecords([
    {
      name: "Blushme",
      instagram_handle: "instagram.com/blushme.lk",
      tiktok_handle: "tiktok.com/@blushme.lk",
      facebook_url: "facebook.com/blushme.lk",
      website_domain: "blushme.lk",
      alternate_domains: ["blushme.com"],
    },
  ]);
  assert.equal(built.records.length, 3);
  for (const record of built.records) {
    assert.equal(record.website_domain, "blushme.lk");
    assert.deepEqual(record.alternate_domains, ["blushme.com"]);
    assert.equal(record.profile_url, record.handle);
    assert.match(record.profile_url, /^https:\/\//);
  }
});

test("the old export shape imports as a website and keeps the platform link", () => {
  const text = JSON.stringify([
    {
      name: "Janet",
      profile_url: "janet.lk",
      instagram_handle: "https://www.instagram.com/janetsrilanka",
      tiktok_handle: "https://www.tiktok.com/@janetsrilanka",
      facebook_url: "https://facebook.com/JanetSriLanka",
    },
  ]);
  const [entry] = parseCompetitorImport(text);
  assert.equal(entry.website_domain, "janet.lk");

  const built = buildCompetitorRecords([entry]);
  const tiktok = built.records.find((record) => record.platform === "tiktok");
  assert.equal(tiktok.profile_url, "https://www.tiktok.com/@janetsrilanka");
  assert.equal(tiktok.website_domain, "janet.lk");
});

test("the new export shape round trips", () => {
  const text = JSON.stringify([
    {
      name: "Spa Ceylon",
      instagram_handle: "https://www.instagram.com/spaceylonofficial",
      tiktok_handle: "https://www.tiktok.com/@spaceylonofficial",
      facebook_url: "https://facebook.com/SpaCeylonAyurveda",
      website_domain: "lk.spaceylon.com",
      alternate_domains: ["spaceylon.com"],
    },
  ]);
  const [entry] = parseCompetitorImport(text);
  assert.equal(entry.website_domain, "lk.spaceylon.com");
  assert.deepEqual(entry.alternate_domains, ["spaceylon.com"]);
  const built = buildCompetitorRecords([entry]);
  assert.equal(built.records.length, 3);
  assert.ok(built.records.every((record) => record.website_domain === "lk.spaceylon.com"));
});
