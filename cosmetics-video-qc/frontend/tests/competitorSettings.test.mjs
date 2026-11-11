import test from "node:test";
import assert from "node:assert/strict";

import { buildBrandViews, normalizeBrandName, pickPlatformRow } from "../src/lib/competitorSettings.js";
import { reconcileCompetitors } from "../src/lib/competitorStore.js";

const row = (overrides) => ({
  id: "row-1",
  name: "BeautyHarbour.lk",
  platform: "youtube",
  handle: "https://www.youtube.com/channel/UC1",
  profile_url: overrides?.profile_url ?? overrides?.handle ?? "https://www.youtube.com/channel/UC1",
  is_active: true,
  created_at: "2026-10-01T00:00:00Z",
  verified_at: null,
  ...overrides,
});

test("P24 P21 leftovers: one chosen row per platform, inactive duplicates ignored", () => {
  const rows = [
    row({ id: "bh-old", created_at: "2026-09-01T00:00:00Z", is_active: false, handle: "https://www.youtube.com", profile_url: "https://www.youtube.com" }),
    row({ id: "bh-channel", created_at: "2026-10-02T00:00:00Z", handle: "https://www.youtube.com/channel/UC1" }),
    row({ id: "bh-handle", created_at: "2026-10-03T00:00:00Z", is_active: false, handle: "https://www.youtube.com/@BeautyHarbourLK" }),
    row({ id: "janet-url", name: "Janet", platform: "instagram", handle: "https://www.instagram.com/janetsrilanka", profile_url: "https://www.instagram.com/janetsrilanka", created_at: "2026-10-01T00:00:00Z" }),
    row({ id: "janet-short", name: "Janet", platform: "instagram", is_active: false, handle: "janetsl", profile_url: "janetsl", created_at: "2026-09-01T00:00:00Z" }),
    row({ id: "spa-bare", name: "Spa Ceylon", platform: "tiktok", is_active: false, handle: "spaceylon", profile_url: "spaceylon", created_at: "2026-09-01T00:00:00Z" }),
    row({ id: "spa-url", name: "Spa Ceylon", platform: "tiktok", handle: "https://www.tiktok.com/@spaceylonofficial", profile_url: "https://www.tiktok.com/@spaceylonofficial", created_at: "2026-10-05T00:00:00Z" }),
    row({ id: "spa-oldurl", name: "Spa Ceylon", platform: "tiktok", is_active: false, handle: "https://www.tiktok.com/@spaceylon", profile_url: "https://www.tiktok.com/@spaceylon", created_at: "2026-10-02T00:00:00Z" }),
  ];
  const brands = buildBrandViews(rows);
  const beauty = brands.find((brand) => brand.name === "BeautyHarbour.lk");
  assert.equal(beauty.youtube_url, "https://www.youtube.com/channel/UC1");
  assert.equal(beauty.active, 1);
  assert.equal(beauty.id, "bh-old"); // the oldest row is the stable brand id
  const janet = brands.find((brand) => brand.name === "Janet");
  assert.equal(janet.instagram_handle, "https://www.instagram.com/janetsrilanka");
  const spa = brands.find((brand) => brand.name === "Spa Ceylon");
  assert.equal(spa.tiktok_handle, "https://www.tiktok.com/@spaceylonofficial");
});

test("P24 a platform with only inactive rows is still shown, but the brand reads off", () => {
  const rows = [
    row({ id: "ig-on", name: "Brand", platform: "instagram", handle: "https://instagram.com/brand" }),
    row({ id: "tt-off", name: "Brand", platform: "tiktok", is_active: false, handle: "https://tiktok.com/@brand" }),
  ];
  const [brand] = buildBrandViews(rows);
  assert.equal(brand.tiktok_handle, "https://tiktok.com/@brand");
  assert.equal(brand.active, 0);
});

test("P24 the active row wins over a newer inactive duplicate", () => {
  const chosen = pickPlatformRow([
    row({ id: "off-new", is_active: false, created_at: "2026-11-01T00:00:00Z" }),
    row({ id: "on-old", is_active: true, created_at: "2026-10-01T00:00:00Z" }),
  ]);
  assert.equal(chosen.id, "on-old");
});

test("P24 the brand id is the oldest row and does not move when the active row changes", () => {
  const rows = [
    row({ id: "oldest", is_active: false, created_at: "2026-01-01T00:00:00Z" }),
    row({ id: "newer", is_active: true, created_at: "2026-06-01T00:00:00Z" }),
  ];
  assert.equal(buildBrandViews(rows)[0].id, "oldest");
});

test("P24 names are compared case/space-insensitively but the display name is kept", () => {
  assert.equal(normalizeBrandName("  Kiki   beauty "), "kiki beauty");
  const brands = buildBrandViews([
    row({ id: "a", name: "Kiki  beauty", platform: "instagram", handle: "https://instagram.com/k" }),
    row({ id: "b", name: "kiki beauty", platform: "tiktok", handle: "https://tiktok.com/@k" }),
  ]);
  assert.equal(brands.length, 1);
  assert.equal(brands[0].name, "Kiki  beauty");
});

test("P24 a save whose server id changed replaces the local row by name, exactly once", () => {
  const local = [{ id: "client-1", _key: "client-1", name: "Cosmetics.lk", instagram_handle: "@cosmetics.lk" }];
  const server = [{ id: "server-1", name: "Cosmetics.lk", instagram_handle: "https://instagram.com/cosmetics.lk" }];
  const merged = reconcileCompetitors(server, local, new Set(["client-1"]));
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, "server-1");
  assert.equal(merged[0]._key, "client-1");
  assert.equal(merged[0].instagram_handle, "@cosmetics.lk"); // in-flight typing survives
});

test("P24 a saved local row never appears twice after the refresh", () => {
  const local = [
    { id: "client-1", _key: "client-1", name: "Cosmetics.lk", instagram_handle: "https://instagram.com/cosmetics.lk" },
    { id: "client-2", _key: "client-2", name: "Janet", instagram_handle: "https://instagram.com/janet" },
  ];
  const server = [{ id: "server-1", name: "cosmetics.lk", instagram_handle: "https://instagram.com/cosmetics.lk" }];
  const merged = reconcileCompetitors(server, local, new Set(["client-2"]));
  assert.deepEqual(merged.map((item) => item.name), ["cosmetics.lk", "Janet"]);
  assert.equal(merged.filter((item) => normalizeBrandName(item.name) === "cosmetics.lk").length, 1);
});
